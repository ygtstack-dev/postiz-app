# Telegram notifications, the phone package and help for the next episode

Status: accepted by delegation (picked on 2026-12-24). Choices marked **call** are the implementer's.

## Intent

The person who runs the channels works from a phone. What went out, what did not and what takes off should reach the phone without opening the app. The numbers and comments that are already read should say what to do in the next episode.

Non-goals: TikTok (published elsewhere), a chat bot that takes commands, anything that publishes by itself, a second way to connect Telegram.

Anti-goals: a Telegram error that delays or fails a post; the same message twice; the bot token in code, logs, stored rows or answers; a changed workflow that breaks the runs that are live.

## Approaches

**Where the messages go.** (1) A chat id typed into the settings. (2) A Telegram channel that is already connected in Postiz. **Picked: 2.** The bot, the pairing and the token exist, and nobody has to find a chat id.

**Where the settings live.** (1) A new table. (2) `Integration.additionalSettings` of the chosen channel, in its present format (`title`, `description`, `type`, `value`). (3) Redis. **Picked: 2.** No schema change, and it survives a reconnect. Their type is `hidden`: the channel's own settings window does not show them, and saving it keeps them. Redis can lose it.

**How failed posts are found.** (1) A call in the publishing workflow. (2) A job that looks for them every five minutes. **Picked: 2.** Nothing is added to publishing.

**Which workflow.** `postMetricsWorkflow` and `upcomingPostsWorkflow` run live and never end, a changed body breaks their replay. **Picked:** a new `chatNotificationsWorkflow`. The code behind existing activities may change, their parameters do not.

## Behavior

### T Telegram notifications
- Off by default. Settings > Global has a card: the channel, and a switch for each message. One channel for an organization. A test button sends one message.
- The provider sends (`sendNotification`), generic code never names Telegram. Channels whose provider has it can be chosen.
- Messages are short, Turkish and plain text. A message over the limit of the platform is cut at a line and says how many are left out.
- **T1 Evening report**, 22:30 Europe/Istanbul by default, the time can be set. One message for the day: per channel what was published (with the views so far when the platform gives them), what failed, what still waits. Drafts are not in it. The chosen notification channel is not in it. A day without posts and without empty days ahead sends nothing. The report is sent up to three hours late (a restart), after that the day is skipped. What went out after the report stands in the next one.
- **T2 An episode takes off.** At the ages the numbers are kept at (6 and 24 hours) the views are compared with the median of the channel at the same age. Sent when they are at least 2 times the median (can be set from 1.5 to 10) and at least 50 views above it. Once for a post of a channel. Nothing is sent with fewer than 5 earlier posts at that age.
- **T3 An episode starts slowly.** Its own switch: at 6 hours at most half of a median of at least 50. Once for a post.
- **T4 Empty day**, a part of the evening report. A day of the next three is expected to have a post when the channel published on at least 3 of the last 4 same weekdays, or on at least 6 of the last 7 days. It is empty without a post in the queue; a draft that is there is mentioned. When only the empty days are on, they are sent alone at the time of the report.
- **T5 Problems.** A post that failed (within about five minutes) and a planned post that will probably fail (the check that already runs every hour). Once for each failure, whatever is edited afterwards, and up to a day late. Failures from before the switch was turned on are not told. When nobody knows whether a post went out, the message says so and asks to look at the channel first.
- Every message is claimed in Redis before it is sent. A refusal gives the claim back and is tried again with the next run while it still makes sense. An answer that never came keeps the claim: a missing message is better than two.
- Sending waits at most 15 seconds and never throws into its caller.
- `RUN_CRON=true` and `TELEGRAM_TOKEN` are needed.

### P The phone package
- A post on a private Telegram channel with one image or one mp4 and a text, planned like every post.
- What the Bot API takes: a caption of 1,024 characters, a photo of 10 MB, any other file of 50 MB when it is uploaded; 5 MB and 20 MB when Telegram fetches it from a URL.
- A text too long for a caption goes out under the media as a message of its own. If only that fails, the post counts as published with a note.
- A file Telegram would not fetch from the URL is uploaded instead. A file over the limit is refused with its size and the limit before anything is sent.
- "Send as file": the image or video arrives in its original quality, Telegram makes a photo smaller. Off by default, existing posts do not change.

### M Where viewers left
- For a published video with a retention curve and captions: the moments with the biggest losses, with the time, the share that left, how much is usual for the channel there, and the sentences said.
- Captions come from the post, else from the platform (kept a day). Without captions the moments are shown without sentences. A loss counts for what is above the usual one of the channel and above the decline of the video around it (at least 3% of all viewers). The end of a part that is watched again is no loss. While fewer than three other videos have a curve at that age, the start and the end of the video are left out.
- Nothing is sent to Claude.

### A Where viewers are
- For a channel whose provider can tell (`viewerCountries`): the countries of the viewers of the last 90 days with their share of views and how long they watched, and the languages that follow from them, the channel's own language apart.
- A country is not a language: the window says that a part of the viewers abroad may speak the language of the channel.

### S Texts from the captions
- In the editor of a YouTube video with captions: "Suggest from captions" gives up to five titles, a description and chapters. The person picks each of them and changes it, nothing is applied by itself. Chapters alone go below the present description, which stays.
- What the platform takes for chapters (the first at 0:00, at least three, ten seconds each) is a rule of the provider. A chapter has to start where a caption starts. Chapters that break the rule are left out as a whole.
- One request, with the organization's own Claude key, within the monthly limit.

### K Check of the captions
- When captions are in the editor: lines that overlap, lines faster than 25 characters a second, lines after the end of the video and times that go backwards are listed with their time. It warns, it does not stop the post.

### V What viewers want
- On the Comments page: a button collects what the newest comments (at most 300) ask for: wishes, questions, complaints, and ideas for episodes, each with the number of comments and up to three of them.
- Claude returns the numbers of comments, the quotes come from our own list. Names are not sent. The texts are of strangers: the call has no tools.
- The last answer is kept for a week in Redis with its date.

## Evidence
Unit tests per rule, end to end against stand-ins for Telegram, the platforms and the Claude API. Not possible here: the real ones.
