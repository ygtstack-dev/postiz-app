# Publishing API of this fork

What this fork adds to the public API, the webhooks and the monitoring. The paths are behind `/api`; the public API takes the API key in `Authorization`. The design is in [the spec](../superpowers/specs/2026-12-22-publishing-reliability-design.md).

The refusals below answer `{ "code": "<code>", "message": "<text>" }`. The older endpoints of the public API answer `{ "msg": "<text>" }`.

## Creating posts safely

`POST /public/v1/posts` with an `Idempotency-Key` header (1 to 255 characters, no spaces) creates the posts once, however often it is sent. Take one key per attempt of the user and send the same body again after a timeout.

| Answer | Meaning |
| --- | --- |
| 200/201 with `Idempotent-Replayed: true` | The first request was successful, this is its answer |
| 400 `idempotency_key_invalid` | The key is empty, too long or has spaces |
| 400 `idempotency_new_posts_only` | The request names the `group` or the `id` of posts. A key only protects new ones |
| 409 `idempotency_in_progress` | The first request still runs, ask again in a few seconds. When the server stopped during that request, this can last 10 minutes |
| 409 `idempotency_outcome_unknown` | The first request stopped while it saved: a channel, a comment or the tags are missing. The message names the posts, check them before sending a new key |
| 422 `idempotency_mismatch` | The key belongs to another body. When the server lost its record of the first request (it stopped, or Redis was emptied), it only checks that the saved posts belong to the same channels and that none is missing |

A key is kept for 24 hours, after that it creates new posts. A request that was refused frees its key. With a monthly post limit, the limit is checked first.

A post whose media was deleted from the library is refused with 400 `media_deleted`, also when it is put back into the queue. Upload the file again. The captions sent with a post have at most 120 KB on YouTube and 200 KB on Facebook (UTF-8). A larger file can be added to a YouTube video once it is published, up to 500,000 characters.

`setId` in the body starts every post from the settings of the same channel in that set; settings in the request win. A link field that is empty in the set counts as not set, so the automatic link preview can fill it. The captions file of a set is never used, it belongs to one video. Refusals: 404 `set_not_found`, 400 `set_channel_not_found`.

`PUT /public/v1/posts/:id/date` with `{ "date": "2026-12-24T18:00:00.000Z" }` moves a draft or a scheduled post that goes out in more than a minute. Refusals: 404 `post_not_found`, 409 `post_not_movable`, 400 `date_in_past`, 400 `invalid_date` for a date with an offset next to a `timezone`. A malformed date or an unknown time zone is a 400 without a code. 503 `post_not_scheduled` means that the publishing job could not be moved: the post keeps its old date, send the same request again. A date without a zone is read as UTC, one without a time as midnight. With `"timezone": "Europe/Istanbul"` it is the local time there and carries no zone of its own. The answer is `{ "postId", "publishDate" }`, the date in UTC.

### YouTube settings of this fork

| Setting | What it does |
| --- | --- |
| `next_video_label` | With a `playlistId` and a public video: the public video of the channel that came out right before it in the playlist gets `<label>: https://youtu.be/<id>` at the end of its description. Give two episodes of a playlist more time between them than an upload takes: what counts is when YouTube published them, and a smaller file can overtake |
| `first_comment` | The channel writes this comment (at most 2,000 characters) once the video is processed. Refused for a private video and one made for kids. YouTube has no request to pin a comment |

Neither fails the post: when YouTube refuses one of them, the video is live and the `error` of the post says what is missing. A label is not added when the previous video has no audio language and the new one gives none (`defaultAudioLanguage`), because YouTube would set it to English.

### Telegram settings of this fork

`send_as_file` (off by default) sends the images and videos of a post as files with their original bytes. The limits, an example of a request and the notifications are in [Telegram](telegram.md).

## Uploading a large file

`POST /public/v1/upload` takes a file in one request. A proxy often ends that at 100 MB; larger files go in parts:

1. `POST /public/v1/upload/chunked` with `{ "size": <bytes>, "name": "episode.mp4" }`. The answer has `id`, `partSize` and `parts`.
2. `PUT /public/v1/upload/chunked/:id/:part?sha256=<hex>` for every part from 1 to `parts`, the bytes as `application/octet-stream`. Every part has `partSize` bytes, the last one the rest. `sha256` is the one of the part. A part can be sent again.
3. `POST /public/v1/upload/chunked/:id/complete` with `{ "sha256": "<hex>" }` of the whole file, or `{}`. The answer is the media, to be used in a post. 202 `{ "status": "verifying" }` means that the file is still being checked: send the same request again.

`GET /public/v1/upload/chunked/:id` lists the `received` and `missing` parts, to go on after an interruption. `DELETE` on the same path gives the upload up. An upload without a new part is removed after 24 hours.

| Answer | Meaning |
| --- | --- |
| 400 | The file is over `MAX_UPLOAD_SIZE_MB` (5120 when it is not set), its type is not supported, or a part is missing or damaged. The message says which |
| 404 | The upload does not exist or is over |
| 409 | The file is being verified |
| 429 | Your organization already has 50 unfinished uploads, or they need more than three quarters of the free disk space |
| 507 | Less than 5 GB would be left on the disk |

## Numbers of the posts

| Request | Answer |
| --- | --- |
| `GET /public/v1/analytics/:integration/videos` | The newest videos of a YouTube, Facebook, Instagram or TikTok channel, also those not published from here. A number the platform does not give is `null`. Refusals: 400 `channel_unavailable` (reconnect the channel), 400 `videos_refused` with the text of the platform, 429 `rate_limited` |
| `GET /public/v1/analytics/post/:postId/history` | The numbers of a post 6, 24, 72, 168 and 672 hours after publishing |
| `GET /public/v1/analytics/:integration/compare?hours=24` | The posts of a channel at the same age, with the median of every metric |
| `GET /public/v1/analytics/:integration/best-times?timezone=Europe/Istanbul` | The median views of the first 24 hours by hour and weekday (0 is Sunday). `missing` says how many posts are needed until there is an answer |
| `GET /public/v1/analytics/scorecard?hours=168` | The 30 newest episodes at the same age (6, 24, 72, 168 or 672 hours): the posts made together for several channels are one row, with the `totals`, the numbers of every channel and a `score`. The score compares the views with the median of the same channels, 1 is a usual episode; it is `null` until a channel has three posts at that age |
| `GET /public/v1/analytics/post/:postId/moments` | Up to five moments of a YouTube video where more viewers left than usual: `from` and `to` in seconds, the share `lost`, the `usual` loss of the channel there and the captions in `text`. `usual` is `null` until three other videos of the channel have a curve at that age. `text` holds up to 200 characters, `captions` says why it is empty (`none`, `failed`). `missing` says why there are no moments to read: `waiting`, `no_curve` or `not_supported`. A video published without captions costs YouTube quota once a day, the captions are then read from there |
| `GET /public/v1/analytics/:integration/countries` | The countries of the viewers of a YouTube channel in the last 90 days with their `share` of the views, and the `languages` that follow from them. Kept for half a day. Refusals: 400 `unsupported_provider`, 400 `channel_unavailable`, 400 `countries_refused`, 429 `rate_limited` |
| `GET /public/v1/analytics/:integration/sources` | What led the viewers to the videos of a YouTube channel in the last 90 days: the `sources` with their `share` of the views, and the words they searched for in `searches`. YouTube names no words while only a few viewers come from the search; `searches` is `null` when they could not be read now. Kept for half a day. Refusals: 400 `unsupported_provider`, 400 `channel_unavailable`, 400 `sources_refused`, 429 `rate_limited` |

The numbers are kept from the first start of this version on. Older posts have none. A post that is published again starts over, its earlier numbers are not shown.

YouTube is days late with a part of them: watch time, `retention_30s`, `relative_retention`, the retention curve, `thumbnail_impressions` and `thumbnail_click_rate`. They are added to the ages from 24 hours on, about four days after that age, for the days (in California, as YouTube counts them) from the publication to it. `retention_30s` is left out for a video over 75 minutes: its curve has no point near 0:30. Until then `waiting` is `true`; after ten more days the age stays as it is. `history` has the curve in the `curve` of `audience_retention` (`position` is 0 to 1 of the `seconds` of the video), `compare` has the curves and their median in `retention`.

Keeping the numbers, and the check behind `post.at_risk`, needs `RUN_CRON=true` like the media cleanup. So does the summary every organization gets on Monday after 06:00 UTC: the posts that were a day old between the last two Mondays at 06:00 UTC, by the views of their first day. An organization with its own Claude key in the settings also gets a paragraph on what stood out and what to try next; without a key, or when it cannot be written, the summary goes out without it.

### Turning on the thumbnail numbers

Enable the **YouTube Reporting API** in the Google Cloud project of the YouTube client; the channels need no reconnect. YouTube starts the reports at the first request and has the first file within two days. Without the API everything else works and the thumbnail numbers stay empty.

## Comments

What the page "Comments" of the panel shows and does, for YouTube, Facebook and Instagram. Every member can use that page, so the API key and the token of every OAuth app can do all of it (a token that is limited to a single platform opens only the MCP endpoint of that platform, every request of this API answers it with 401). Drafts and subjects are written by [Claude](#texts-by-claude).

| Request | Answer |
| --- | --- |
| `GET /public/v1/comments` | The newest `comments` of all channels with their `replies`, and the `channels` they come from. A channel that cannot be read has an `error` with a `code` (`channel_unavailable`, `comments_refused`, `rate_limited`, `comments_failed`), the others are listed all the same. `answered` says that the channel had the last word, `canHide` of a channel that its comments can be hidden, `replyMaxLength` how many characters a reply may have. The list of a channel is kept for five minutes |
| `GET /public/v1/comments?integration=:integration` | The same for one channel, the others are not asked. 404 `channel_not_found` for a channel that is not in the list of all: it belongs to another organization, is disabled, or its platform gives no comments |
| `POST /public/v1/comments/:integration/reply` | Publishes `{ "commentId", "message" }` as a reply of the channel and answers 201 with the reply. Refusals: 400 `reply_refused` with the text of the platform, 409 `already_answered`, 503 `reply_unknown`: the reply may be there, look before sending another one |
| `POST /public/v1/comments/:integration/hide` | `{ "commentId", "hidden": true }` hides the comment or reply of a viewer, `false` shows it again. Answers 201 `{ "hidden" }`. Refusals: 400 `hide_refused` with the text of the platform, 503 `hide_unknown`: read the list again, it shows whether the comment is hidden |
| `POST /public/v1/comments/drafts` | Drafts for up to ten comments: `{ "comments": [{ "id", "own", "text", "post", "replies": [{ "own", "text" }] }], "tone" }`. `post` is the title of the post, `replies` has at most ten, `tone` can be left out. Answers 201 `{ "drafts": [{ "id", "text" }] }`; `text` is empty for a comment that needs no reply. Nothing is sent |
| `POST /public/v1/comments/subjects` | Sorts the newest comments (300 at most) into what viewers wish for, ask, complain about and suggest: `subjects` with their `kind`, `text`, `count` and up to three `quotes`. Refusals: 400 `comments_too_few` (under five), 400 `comments_failed` (too few, and a channel could not be read), 400 `comments_collecting` (one is on its way, read it with `GET`) |
| `GET /public/v1/comments/subjects` | The last collection, for a week. `{}` when there is none |

Reply and hide also refuse with 404 `channel_not_found`, 400 `unsupported_provider`, 400 `channel_unavailable` (reconnect the channel) and 429 `rate_limited`. A body that is not valid is a 400 without a code.

`already_answered` protects a comment from a second reply for a day after one was sent from the panel or with this API. A reply written on the platform itself only shows in `answered`, look at that first. The refusal comes with the `replyId` of the first one (without it while that one is still being sent). To reply again on purpose, send that id in `seen`: `{ "commentId", "message", "seen": ["<replyId>"] }`. The same goes for the `replyId` of `reply_unknown`.

YouTube leaves a hidden comment out of its list: once the kept list is over, it can only be shown again with its id or in YouTube Studio.

## Languages and captions of a video

For a published post with a video on YouTube, `:id` is the one of the post.

| Request | Answer |
| --- | --- |
| `GET /public/v1/posts/:id/languages` | The `title` and `description` as they are on the platform now, their `language`, the other `languages` the video has texts in, and the limits `maxTitle` and `maxDescriptionBytes` |
| `GET /public/v1/posts/:id/captions?language=tr` | `{ "captions" }` as the text of an SRT file: those the post was published with, else those of the video. Empty when there are none in that language |
| `POST /public/v1/posts/translate` | Translates `{ "from", "language", "title", "maxTitle", "description", "lines" }` and answers 201 `{ "title", "description", "lines" }`. `lines` are the texts of at most 25 captions, send a longer file in parts. Nothing is saved. Written by [Claude](#texts-by-claude) |
| `POST /public/v1/posts/:id/languages` | Adds `{ "from", "language", "title", "description", "captions" }` to the video. A title and description it has in that language are replaced, captions are not. `from` is the language of the texts the video has, `captions` (SRT) can be left out. Answers 201 `{ "captions" }`: `uploaded`, `null` without a file, or `exists` when the video already has captions in that language. Those stay and the file was not sent: delete them in YouTube Studio first. 400 `captions_refused`: the texts are saved, only the file is missing, send it with `POST /public/v1/posts/:id/captions` |
| `POST /public/v1/posts/caption-texts` | Titles to pick from, a description and chapters for a video, from its captions: `{ "integration", "captions", "title", "description" }`, the last two empty when there are none yet. Answers 201 `{ "titles", "description", "chapters" }`. The post does not have to exist, nothing is saved. Refusals: 404 `channel_not_found`, 400 `unsupported_provider`, 400 `captions_empty`. Written by [Claude](#texts-by-claude) |

The requests with `:id` refuse with 404 `post_not_found`, 404 `channel_not_found` (the channel of the post was removed), 400 `captions_not_published`, 400 `captions_not_video`, 400 `languages_not_supported`, 400 `languages_refused` with the text of the platform, 400 `channel_unavailable` and 429 `rate_limited`.

Every `POST` under `/public/v1/posts` is limited, unlike in the panel: `API_LIMIT` requests an hour for each of them (30 in the `docker-compose.yaml` of this repository, 90 when it is not set). Above it the answer is a 429 without a `code`, and `Retry-After` says how many seconds are left. A translation needs one request for every 25 captions, so 600 captions in one language take 24 of them.

## The cover of a published video

`POST /public/v1/integrations/:id/videos/:videoId/cover` with `{ "path": "<address>" }` gives a video on YouTube or Facebook another cover and answers 201 `{ "changed": true }`. `:id` is the channel, `:videoId` the id of the video on the platform. The video does not have to be published from here, `GET /public/v1/analytics/:integration/videos` lists the ids. `path` is the `path` an upload answered with, of a .png, .jpg, .gif or .webp in the media of the organization. The file goes to the platform as it is: YouTube takes JPEG and PNG, Facebook up to 10 MB.

| Answer | Meaning |
| --- | --- |
| 400 `cover_refused` | The platform refused the cover, `message` is its own text. That is also the answer when the channel has reached the limit YouTube sets on new covers (send it again later), and when the image could not be read |
| 400 `unsupported_provider` | The platform of the channel cannot change a cover |
| 400 `channel_unavailable` | Reconnect the channel |
| 404 `channel_not_found` | The channel is not one of the organization |
| 404 `media_not_found` | The image is not in the media of the organization, upload it first |
| 429 `rate_limited` | The platform limits all requests of the channel, try again in a few minutes |
| 503 `cover_unknown` | The platform did not answer clearly. Send the same request again, the cover is only replaced |

A `:videoId` or a `path` that is not valid is a 400 without a code.

## Texts by Claude

Four requests are answered by Claude: `comments/drafts`, `comments/subjects`, `posts/translate` and `posts/caption-texts`. They cost money on the organization's own Claude key, within its monthly limit, and take up to a minute. `comments/subjects` reads the comments first and can take a minute and a half. When the proxy in front of the server gives up before that, do not ask again: read the result with `GET`.

`GET /public/v1/settings/ai` says whether there is a key (`hasKey`), the `model`, the `monthlyLimit` and what was `spent` this month in US dollars, and the `models` with their prices. It never has the key.

Refusals: 400 `ai_not_configured` (no key), 400 `ai_budget_reached` (the request does not fit in the limit), 400 `ai_no_credit`, 400 `ai_key_refused`, 400 `ai_model_unavailable`, 400 `ai_refused`, 400 `ai_failed`, 503 `ai_rate_limited`, 503 `ai_unavailable`. 402 when the plan of the organization has no AI.

**The key, the model and the limit are only changed in the panel**, by an admin. The limit is there to stop a tool that asks too often; with a request for it the same tool could raise it.

## Cleaning up the media

| Request | Answer |
| --- | --- |
| `GET /public/v1/media/cleanup` | Whether the files the posts no longer need are deleted (`enabled`), after how many `days`, whether uploads no post ever used go too (`unattached`), and what the last run and all runs freed |
| `GET /public/v1/media/cleanup/preview?days=7` | What would be deleted with that many days, the saved number without `days`: `count` and `bytes`, also by the reason in `groups`. Uploads no post ever used are always in `groups.unattached`, but in the total only while the saved `unattached` is `true` |
| `PUT /public/v1/media/cleanup` | Saves `{ "enabled", "days", "unattached" }` and answers like `GET`. `days` is 1 to 365, `unattached` stays as it is when it is left out |

The files are gone for good, so look at the preview first, and at `groups.unattached` before `unattached` is switched on. As in the panel only an admin can change it: the API key can, the token of an OAuth app when its member is an admin, else 402 "Only an admin of this organization can do this.".

## Notifications in a chat

The settings of the card "Chat notifications" of the panel. What the messages say and when they go out is in [Telegram](telegram.md#notifications).

| Request | Answer |
| --- | --- |
| `GET /public/v1/notifications/settings` | The settings, the `channels` that can be chosen and the names of the `platforms`. `channel` is `null` while they are off. `scheduler` is `false` when the server does not run the jobs behind the messages |
| `PUT /public/v1/notifications/settings` | Saves all the settings at once and answers like `GET`. `channel` is the `id` of one of the `channels`, `null` switches the notifications off and forgets the settings, and so does a request without `channel`. Refusals: 404 `channel_not_found`, also for a channel of another organization. A value that is not valid is a 400 without a code |
| `POST /public/v1/notifications/test` | Sends a test message to the saved channel and answers 201 `{ "sent": true }`. Refusals: 404 `channel_not_found` when no channel is saved, 400 `channel_unavailable` (reconnect the channel), 400 `notification_refused` with the text of the platform, 429 `rate_limited`, 503 `notification_failed`, 503 `notification_unknown`: the message may be there, look before sending another one |

`GET /public/v1/notifications` is something else: the list behind the bell of the panel.

**Who can change them.** In the panel only an admin of the organization saves the settings and sends the test, every member can see them. The API keeps to that:

- The API key can do all three. Only the owner and the admins of the organization see it, and they may change the settings in the panel too (when the owner is a super admin of the installation, the admins do not see it). A key somebody copied works until a new one is made, also after that person is no longer an admin.
- The token of an OAuth app (`pos_…`) has the role its member has at that moment. When that is not an admin, `PUT` and `POST` answer 402 with "Only an admin of this organization can do this.", `GET` works.
- Without a key every request is a 401.

## Questions to the assistant

The MCP server has four read-only tools for these numbers: `postsCompareTool`, `postHistoryTool`, `bestTimesTool` and `postsScorecardTool` (every episode over all its channels). The MCP endpoints of a single platform (`/mcp-oauth-dynamic-<platform>`, `/mcp-oauth-claude-<platform>`) do not have them.

An app that signs in instead of using the API key (Claude, Cursor) connects to `<NEXT_PUBLIC_BACKEND_URL>/mcp-oauth-dynamic`, or with `-<platform>` at the end to open only the channels of that platform. It asks `/.well-known/oauth-*` (some also `/.well-known/openid-configuration`) at the root of the same host how to sign in: the proxy has to send these to the backend, without the path of the backend address (`/api`). `var/docker/nginx.conf` of the image does.

## What a channel can do

`GET /public/v1/integrations` says for every channel which of these requests its platform answers:

| Field | Request |
| --- | --- |
| `channelVideos` | `GET /public/v1/analytics/:integration/videos` |
| `viewerCountries` | `GET /public/v1/analytics/:integration/countries` |
| `viewerSources` | `GET /public/v1/analytics/:integration/sources` |
| `comments` | `GET /public/v1/comments` and the requests to reply and hide |
| `uploadCaptions` | `POST /public/v1/posts/:id/captions` |
| `videoLanguages` | the languages and captions of a video |
| `videoCover` | `POST /public/v1/integrations/:id/videos/:videoId/cover` |

## Webhooks

A webhook chooses its events; one that existed before gets `post.published` only.

| Request | Answer |
| --- | --- |
| `GET /public/v1/webhooks` | The webhooks with their `url`, `events` and `integrations`, here as `[{ "integration": { "id", "name", "picture" } }]`. `hasSecret` says whether there is a secret, the secret itself is never in the answer |
| `POST /public/v1/webhooks` | Creates one from `{ "name", "url", "integrations": [{ "id" }], "events" }` and answers 201 `{ "id" }`. An empty `integrations` means all channels, without `events` it gets `post.published`. An `id` is ignored. 402 when the plan has no more webhooks |
| `PUT /public/v1/webhooks` | The same body with the `id` of the webhook. All fields are replaced, only `events` can be left out to stay as they are |
| `DELETE /public/v1/webhooks/:id` | Deletes it |
| `POST /public/v1/webhooks/:id/secret` | Creates a new secret and answers 201 `{ "secret" }`, the only time it can be read. The secret before stops working at once |
| `POST /public/v1/webhooks/send?url=…&id=…` | Sends the body as a test to `url` and answers `{ "send": true }`, or `false` when it did not arrive. With the `id` of the webhook that has this address it is signed, with any other `id` it is sent without a signature |

`url` must be a public HTTPS address. To change, to delete or to give a secret to a webhook that is not one of the organization is 404. A channel that is not one of the organization, or is named twice, is 404 `channel_not_found`, and nothing is saved.

| Event | When | Each post has in addition |
| --- | --- | --- |
| `post.published` | Published | |
| `post.failed` | The publish ended with an error | `error` |
| `post.at_risk` | Due in the next 6 hours and probably not publishable: the channel must be reconnected, a file is missing, settings are refused. Checked once an hour, so not for a post made shortly before, and a repeating post is only checked before its first time | `problems` |

The body is an array of posts. Do not publish again on `post.failed` alone: with a filled `releaseURL` the post is live and only a part of it failed (its thumbnail, a comment), and `error` can also say that the platform did not confirm the post. `error` is `null` when nothing readable is known.

Answer with 2xx within 15 seconds. Otherwise the delivery is tried again after 1, 2, 4, 8 and 16 minutes, then a notification names the webhook. `X-Postiz-Delivery` is the same on every attempt: use it to ignore a delivery you already took. `post.published` is tried again only for a webhook with a secret; without one it is sent once, as it always was.

Give the final address: only a `post.published` without a secret follows a redirect. For every other delivery a redirect counts as a failure, because it would lose the body.

"Send test" sends example posts as `post.published`. The test of a saved address is signed with its secret, and its `X-Postiz-Delivery` starts with `test_`.

With a secret (Settings, Webhooks, Edit, or the request above) every request has `X-Postiz-Signature: t=<seconds>,v1=<signature>`:

```js
const { createHmac, timingSafeEqual } = require('crypto');

// rawBody is the text of the request as it arrived, before it is parsed
function isFromPostiz(headers, rawBody, secret) {
  const { t, v1 } = Object.fromEntries(
    headers['x-postiz-signature'].split(',').map((part) => part.split('='))
  );
  const event = headers['x-postiz-event'];
  const delivery = headers['x-postiz-delivery'];
  const expected = createHmac('sha256', secret)
    .update(`${t}.${event}.${delivery}.${rawBody}`)
    .digest('hex');
  return (
    Math.abs(Date.now() / 1000 - Number(t)) < 300 &&
    v1.length === expected.length &&
    timingSafeEqual(Buffer.from(v1), Buffer.from(expected))
  );
}
```

A new secret replaces the old one at once, also for deliveries that are tried again.

## Health

`GET /monitor/health` needs no key. It answers 200 when everything works and 503 when something does not:

```json
{
  "status": "error",
  "checks": {
    "database": "ok",
    "redis": "ok",
    "workers": "error",
    "disk": "ok",
    "posts": "ok"
  }
}
```

| Check | `error` means |
| --- | --- |
| `database`, `redis` | No answer within 5 seconds |
| `workers` | No worker takes the publishing jobs |
| `disk` | Less than 5 GB left for uploads (local storage only) |
| `posts` | A scheduled post is more than 2 hours late on a channel that works |

Watch it with an uptime monitor that sends you a message. Do not use it as the health check that restarts the container: a restart brings back neither a full disk nor an unreachable database, and it interrupts running uploads. The answer is kept for 15 seconds.

`GET /monitor/queue/:name` answers 200 when a worker takes the jobs of that queue (`main`, `youtube`, `facebook`, ...), 503 when none does and 404 for a queue there is not.
