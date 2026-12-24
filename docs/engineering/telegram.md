# Telegram

How a Telegram channel is connected and what goes out on it: planned posts (the phone package) and the notifications of this fork. The design is in [the spec](../superpowers/specs/2026-12-24-telegram-and-episode-help-design.md), the rest of the public API in [the publishing API](publishing-api.md).

## Server variables

| Variable | What it is for |
| --- | --- |
| `TELEGRAM_TOKEN` | The token of the bot. The backend connects channels with it, the orchestrator publishes and sends the notifications |
| `TELEGRAM_BOT_NAME` | The username of the bot without the `@`. The connect window shows it when Telegram does not answer |
| `RUN_CRON` | `true` starts the jobs behind the notifications. Posts go out without it |

Restart the backend, the orchestrator and the frontend after a change.

The token is a password: whoever has it can post on every connected channel. Keep it in the environment of the server only. If it was ever seen by somebody else, get a new one from BotFather with `/revoke` and replace `TELEGRAM_TOKEN`. The channels stay connected as long as it is the same bot.

## Making the bot

1. Open [@BotFather](https://t.me/BotFather) in Telegram and send `/newbot`.
2. Give it a name, then a username that ends in `bot`.
3. BotFather answers with the token. Put it into `TELEGRAM_TOKEN` and the username into `TELEGRAM_BOT_NAME`, then restart.

Use a bot of its own for every installation, and give it no webhook. Postiz asks Telegram for the new messages while a channel is being connected (`getUpdates`), and Telegram answers only one reader.

## Connecting a private channel

1. In Telegram make a new channel and choose "Private".
2. In Postiz choose "Add Channel", then Telegram. The window shows a QR code and a link that add the bot as an admin with the rights to post and to delete messages. Pick the channel there. Or open the channel in Telegram and add the bot as an admin by hand: the username has to be exactly the one the window shows.
3. Press "I added the bot, continue". The window shows a line like `/connect a1B2c3D4e5`.
4. Post that line in the channel. Postiz looks for it every two seconds and connects the channel it was posted in.
5. The bot deletes the line and its own answer. Without the right to delete messages it asks you to remove them.

The photo of the channel is copied when it is connected. For a new photo, connect the channel again.

## What a post can have

| | Limit |
| --- | --- |
| Text without media | 4,096 characters |
| Text under an image or a video | 1,024 characters. A longer one, up to 4,096, goes out as a message of its own under the media |
| Image | 10 MB, width and height together at most 10,000 pixels, one side at most 20 times the other |
| Video | 50 MB, mp4 |
| With "Send as file" | 50 MB for each file, images too |
| Several files | Albums of 10. The text is under the first one |

The characters are counted as a reader sees them, without the formatting. 1 MB is 1,048,576 bytes.

Telegram fetches a file from its public address when it can: images up to 5 MB, videos up to 20 MB. Postiz uploads everything else, also what Telegram could not fetch and every file of the local storage. This needs no setting.

A file over the limit is refused with its size and the limit when the post is planned, and again before it goes out. Nothing is sent then.

**Send as file** is a setting of the post, off by default. The image or video arrives as a file with its original bytes. Without it Telegram makes images smaller.

### When something goes wrong

| What happened | What Postiz does |
| --- | --- |
| Telegram refuses the post | The post fails with the reason Telegram gives |
| Telegram asks to wait up to a minute (429) | Waits and sends again, three times at most. A longer wait fails the post |
| Telegram cannot be reached, or the connection fails before it is secured (a reset during the TLS handshake, a wrong certificate) | Tries again three times, then the post fails. Nothing was sent |
| The connection breaks after that, or Telegram does not answer in five minutes | The post fails with "Telegram may have already published this post". It is **not** sent again: look at the channel first |
| Telegram answers with an error of its own (5xx) | The same: the post ends without another try, Telegram may have taken it |
| Telegram did not take an album because of one of its files (`group send failed`) | Nothing was sent. The files are uploaded and the album is sent once more |
| Telegram says that a part of an album was not sent | Ends like a post without an answer: the other part may be in the channel |
| The post needs more than eight minutes, with its waits and all its messages | Nothing more is sent. The post fails, or is published with a note when its media is out |
| The media is out, the text under it or a later album is not | The post is published, and its note says what is missing |

The Bot API has no way to ask whether a message arrived, and no key that would make a second one harmless. So a post without an answer is never repeated by itself. The eight minutes are there because older workflows start a publish again after ten.

## The phone package with the public API

One image or one mp4, a text and a date. The paths are behind `/api`, the API key goes into `Authorization`.

Find the id of the channel, its `identifier` is `telegram`:

```bash
curl -H "Authorization: $POSTIZ_API_KEY" \
  https://postiz.example.com/api/public/v1/integrations
```

Upload the file. The answer has the `id` and the `path` for the post:

```bash
curl -H "Authorization: $POSTIZ_API_KEY" \
  -F "file=@episode-12.mp4" \
  https://postiz.example.com/api/public/v1/upload
```

Plan the post:

```bash
curl -X POST https://postiz.example.com/api/public/v1/posts \
  -H "Authorization: $POSTIZ_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: episode-12-phone-package" \
  -d '{
    "type": "schedule",
    "date": "2027-01-15T15:00:00.000Z",
    "shortLink": false,
    "tags": [],
    "posts": [
      {
        "integration": { "id": "<id of the channel>" },
        "value": [
          {
            "content": "<p><strong>Bölüm 12</strong></p><p>Başlık, açıklama ve etiketler</p>",
            "image": [{ "id": "<id of the file>", "path": "<path of the file>" }]
          }
        ],
        "settings": { "send_as_file": true }
      }
    ]
  }'
```

The date is in UTC. Of the formatting `<strong>`, `<u>`, `<p>` and `<br>` arrive, other tags are removed. Leave `settings` as `{}` for a post Telegram may shrink. With the `Idempotency-Key` the same request can be sent again after a timeout without a second post.

## Notifications

Short messages in Turkish about what went out, what did not and what takes off. They are off by default: choose the channel and the messages in Settings, on the tab "Global Settings", in the card "Chat notifications". One channel for an organization; "Send a test message" shows whether it works. Only an admin can change them, also with the public API.

| Message | When |
| --- | --- |
| Report of the day | 22:30 Europe/Istanbul, the time can be changed; before noon it is about the day before. What was published on each channel with the views so far, what failed, what still waits. Up to three hours late after a restart, then the day is skipped. What went out between the report and midnight stands in the next one, under "Dün rapordan sonra çıkanlar". A day without posts and without empty days ahead sends nothing |
| Empty days | In the report, or alone at its time: a day of the next three without a post, although the channel published on at least 3 of the last 4 same weekdays or on at least 6 of the last 7 days |
| An episode takes off | 6 and 24 hours after publishing: at least 2 times the median of the channel at that age (1.5 to 10 can be set) and at least 50 views above it. Needs 5 earlier posts at that age |
| An episode starts slowly | After 6 hours: at most half of a median of at least 50. Needs 5 earlier posts too |
| Problems | A post that failed, within about five minutes, or up to a day later when the server was away. The same post is told again when it fails again. A planned post that will probably fail, checked once an hour |

They need `RUN_CRON=true` and `TELEGRAM_TOKEN`.

The same settings with the public API, the API key goes into `Authorization`. Save them, then send a test message:

```bash
curl -X PUT https://postiz.example.com/api/public/v1/notifications/settings \
  -H "Authorization: $POSTIZ_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "channel": "<id of the channel>",
    "report": true,
    "time": "22:30",
    "takeoff": true,
    "factor": 2,
    "slowStart": true,
    "emptyDays": true,
    "problems": true
  }'

curl -X POST https://postiz.example.com/api/public/v1/notifications/test \
  -H "Authorization: $POSTIZ_API_KEY"
```

`time` is in Istanbul, `factor` is 1.5 to 10. `"channel": null` switches them off. The refusals and who can change the settings are in [the publishing API](publishing-api.md#notifications-in-a-chat).

What "Problems" says of a failed post:

| Message | What it means |
| --- | --- |
| ❌ … çıkmadı | It is not on the platform. The reason follows |
| ❓ … yayımlanıp yayımlanmadığı bilinmiyor | The platform did not confirm it. Look at the channel before posting it again |
| ⚠️ … yayında ama … | It is on the platform, something after it (a comment) is missing or not confirmed |

- Only failures after "Problems" was switched on are told. The moment is kept in Redis. When Redis does not have it, after the update that brought this or after a loss of its data, the first run counts as the moment, and nothing older is told.
- A failure after the report of the day is not repeated in the next one. Without "Problems" only the calendar shows it.
- Errors stored before the update that brought ❓ do not say that the outcome is unknown. Such a post still counts as "çıkmadı", with the English reason of the platform that says to look first.
- Posts of the workflows up to 1.1.0 store nothing after their last try. An error the workflow could still try again counts as the last one after an hour, as ❓. A comment under a post is told only when the workflow gave it up: its next try waits for the delay of the comment, and one that works leaves the error on the post.

A notification is plain text without a link preview. One over 4,096 characters is cut at a line, and its last line says how many are left out (`… 12 satır daha var`). Sending waits 15 seconds at most. A message Telegram refused is tried again with the next run while it still makes sense. One without an answer is not: a missing message is better than two.
