# Publishing reliability and episode insights

Status: accepted by delegation (the user asked for the whole list on 2026-12-22 and left the choices to the implementer). Choices marked **call** are the implementer's.

## Intent

The fork publishes episodes to YouTube, Facebook, Instagram and TikTok. Publishing works; what is missing is hearing about a problem in time, retrying without duplicates, and comparing episodes at the same age.

Non-goals: merging upstream, changing how a post is published, moving posts automatically to a "better" hour, disk or backup monitoring of the server.

Anti-goal: a safety feature that makes a healthy channel or post fail.

## Constraints

- Workflow files that are deployed are frozen; activity parameters are frozen. Activity bodies may change.
- Schema changes are additive, with defaults, applied by `prisma db push`.
- No raw SQL. No platform name in generic code: platform behavior goes through an optional provider method.
- Existing webhook consumers keep receiving exactly what they receive today.

## Approaches

**Failure webhook.** (1) A new `postWorkflowV114` that sends it at every terminal point: explicit, but the posts already queued run V113 and would stay silent for weeks. (2) Send it from the `changeState` activity when the stored error is final: covers the versions that still run at once (see Known limits for the oldest). **Picked: 2.** An unmapped error is stored and then retried by the workflow, so it is not final; the workflow ends that case with a text error, which is.

**Webhook retry.** (1) Loop inside the activity: lost when the worker restarts, holds the post workflow. (2) One small Temporal workflow per delivery with a retry policy. **Picked: 2.**

**Idempotency.** (1) New table. (2) Redis only: forgets after a restart and cannot tell a half-saved request. (3) Redis for the lock and the stored answer, plus a `batchId` derived from the key, so the posts themselves prove that the request already ran. **Picked: 3.**

**Statistics history.** (1) A row per post per day: unbounded calls, ages do not line up. (2) A row per post at fixed ages. **Picked: 2** with ages of 6, 24, 72, 168 and 672 hours: 5 platform reads per post, and "first 24 hours" is directly comparable.

**Preflight.** (1) Refresh the channel token early: a network blip would flag a healthy channel and block its posts. (2) Ask the platform read-only through an optional provider method and only report a definite refusal. **Picked: 2.**

**Rollback.** (1) `--accept-data-loss`: a rollback would delete tables. (2) Start anyway when the database only has *more* than the schema. **Picked: 2.**

## Behavior

### R1 CI gate
`ygt image` builds nothing unless the library tests, the backend tests and the frontend type check pass on the same commit.

### R2 A live video with a refused extra carries a note
When a video is live and the platform refused its captions, playlist (YouTube), or cover, captions or AI label (Facebook), the post gets a note naming what was refused, through the existing note mechanism (calendar, in-app notification, first one by e-mail). The post stays published. Nothing refused: no note. A YouTube token that runs out during the upload is renewed for these extras; when it can not be, they are named in the note and the video is not uploaded again.

### R3 Webhooks
- Events: `post.published`, `post.failed`, `post.at_risk`. A webhook has a list of events; every existing and new webhook starts with `post.published` only.
- Body stays the array of posts sent today. `post.failed` adds `error` (the same curated text the calendar shows, `null` when there is none, never the raw failure). `post.at_risk` adds `problems`.
- `post.failed` is sent for every end of a publish: a text, a refusal, a timeout, and any error of a step after the publish. Only an unexplained error of the publish itself is tried again and sent nothing for.
- Headers: `X-Postiz-Event`, `X-Postiz-Delivery` (same value on every retry) and, when the webhook has a secret, `X-Postiz-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<event>.<delivery>.<body>">`.
- A delivery that is not answered with 2xx within 15 seconds is retried: 6 attempts, 1 minute doubling to at most 30. After the last one an in-app notification names the webhook. `post.published` is retried only for a webhook with a secret: receivers from before the retries may act on every request they get.
- The secret is created on request, shown once, stored encrypted, and never returned by a list. A deleted webhook stops its retries.
- A redirect is followed only by `post.published` without a secret, as before this change. Elsewhere it is a failed delivery: most redirects turn the POST into a GET without the body.
- The test of a saved webhook is signed like its deliveries, as long as it goes to the saved address.

### R4 Preflight
Every hour the posts due in the next 6 hours are checked: channel disabled or waiting for a reconnect, the platform definitely refusing the channel, media missing from local storage, settings the provider refuses. A problem sends an in-app notification, an e-mail and `post.at_risk`, once per post, date and set of problems. It never changes the channel or the post. An unanswered platform check is not a problem.

### R5 Public API
- `POST /public/v1/posts` takes an optional `Idempotency-Key` (1-255 printable ASCII characters, 24 hours, per organization). Same key and body: the stored answer with `Idempotent-Replayed: true`. Same key, other body: 422 `idempotency_mismatch`. Still running: 409 `idempotency_in_progress`. A refused request frees the key.
- After a crash or a lost answer the saved posts decide: all channels, comments and tags (of those the organization has) there means the first request succeeded, and publishing jobs that are missing are started. Anything incomplete: 409 `idempotency_outcome_unknown`. The lock of a crashed request ends after 10 minutes. The `batchId` holds the 24-hour window, so a key used again later gets its own batch.
- `PUT /public/v1/posts/:id/date` `{ "date": ISO, "timezone"?: IANA name }` moves a draft or a queued post that is due in more than a minute (a post on its way to the platform would go out twice). Unknown post 404 `post_not_found`; anything else 409 `post_not_movable`; a past date 400 `date_in_past`; a date with an offset next to a time zone 400 `invalid_date`; no new publishing job after the move 503 `post_not_scheduled`.
- `POST /public/v1/posts` takes an optional `setId`: each post starts from the settings of the same channel in the set, and its own settings win. Set `tags` and `shortLink` fill in when the request leaves them out. Unknown set 404 `set_not_found`; a channel the set does not have 400 `set_channel_not_found`.

### R6 Channel videos
`GET .../analytics/:integration/videos` also answers for YouTube, Facebook and both Instagram channel types. A number the platform does not give is `null`, never 0. At most the 200 newest videos.

### R7 History and comparison
- An hourly job stores the metrics of each published post at 6, 24, 72, 168 and 672 hours. A capture that would be late by more than 10% of the age (at least 2 hours) is skipped, not stored under a wrong age. Repeating posts are left out, one post has several publications. A post without numbers is asked for three times per age. Numbers captured before the current publication of a post are neither shown nor compared, and the next capture replaces them.
- `GET .../analytics/post/:postId/history`: the ages of one post. `GET .../analytics/:integration/compare?hours=24`: the channel's posts at that age, newest first, with the median of each metric. Dashboard and public API.

### R8 Best time
`GET .../analytics/:integration/best-times?timezone=Europe/Istanbul` groups the 24-hour views by local hour and weekday. A group needs 3 posts and the channel 10 posts, otherwise the answer says how many are missing. It reports medians against the channel median. It never moves a post.

### R9 Starting on a newer database
When `prisma db push` refuses, the start continues only if every difference is something the database has in addition. Anything the schema needs and the database lacks still stops the start. Prisma runs from the image, not from a download.

### R10 Health
`GET /monitor/health` answers 200 or 503 with `ok`/`error` for the database, Redis, the Temporal workers, free disk (local storage, 5 GB) and overdue posts (queued more than 2 hours past their time, on a usable channel, not repeating). No other detail, it is unauthenticated. `GET /monitor/queue/:name` reports the real worker of that queue.

## Assumptions to confirm

Lead time 6 hours, ages 6/24/72/168/672, thresholds 3 and 10 posts, 5 GB, 2 hours. They are constants at the top of the file that uses them.

## Known limits

- TikTok tokens rotate on refresh, so preflight only asks TikTok while the stored token is still valid.
- Facebook documents no readable video list; the list is built from the Page's published posts and `video_insights`.
- Best time is a correlation over few posts, the interface says so.
- `post.failed` follows the errors the workflow stores. The workflows before `postWorkflowV106` try again after a timeout, those before V111 end without a last error when their attempts run out: for them the event can be early or missing. This fork started on V113, only a database taken over from an older installation can still run them.
- When the server stops between storing an upload and saving its row, a file stays on the disk that nothing points to. The cleanup works from the rows and does not find it.
- The media cleanup also removes files that were deleted from the media library, once the chosen days have passed and nothing needs them. An organization that turned the cleanup on before this version gets that with the upgrade; the settings screen counts them as a group of their own. **Assumption**: whoever deletes a file from the library does not want it back.
- On cloud storage the preview and every run ask once for each file that was ever cleaned, 50 at a time: the row does not say that its file is gone. Worth a column of its own once that is many thousands.
- A file whose uses take more than 15 seconds to read stays until a later run: the lock a save waits for lasts 30 seconds, and a file is never deleted with an answer older than its lock.
- The captions of a post are limited to 120 KB on YouTube: every step of the publishing job stores them in the history of the job, and Temporal ends a job at 50 MB. Larger ones can be added once the video is published. Facebook itself takes 200 KB.
- Facebook decides what is a Reel. A video it refuses as one gets a message with the limits and the way out (Page video); the post is not published as a Page video by itself.
- Preflight asks TikTok with the stored token. A token TikTok refuses before it expires is reported, although a refresh at publishing time could still bring the channel back.
- A check of the provider that breaks off (a picture it could not download) is no problem of the post, it is checked again the next hour.
