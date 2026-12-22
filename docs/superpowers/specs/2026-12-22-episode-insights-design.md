# Faster releases, episode insights and YouTube follow-ups

Status: accepted by the owner ("build the eight you proposed"), the choices
marked **assumption** were made without them and can be changed.

## Why

The channels publish episodes of one show on several platforms. The numbers kept
since the last change compare posts at the same age, but the most telling
YouTube numbers were wrong or absent at 6 and 24 hours, an episode could only be
looked at one channel at a time, and two chores after every episode were done by
hand (the link to the next episode, the first comment). Every release also made
the server download about 1.6 GB.

## What changes

1. **Image.** The dependencies are their own layer, made from the files the
   install reads, and the workflow keeps its layers in the registry
   (`ygt-cache`), so a release without a new dependency downloads the build
   only. The build cache of Next.js, the pnpm and the npm caches stay out of the
   image. The tests and the image run at the same time, the image gets its tag
   only when both passed.
2. **Late numbers.** YouTube Analytics is two to three days behind. A provider
   marks such a metric (`delayed`), it is left out when an age is captured, and
   an hourly step adds it once the platform has it (`delayedPostAnalytics`).
   `PostMetrics.completedAt` says that it was added; null means it is waited for.
3. **Thumbnail impressions and click rate** come with the late numbers, from the
   daily reach reports of the YouTube Reporting API.
4. **Where viewers leave.** The retention curve is kept with the late numbers,
   next to "still watching at 0:30" and the retention against videos of the same
   length. The analytics page draws an episode against the median of the others.
5. **Scorecard.** One row per episode over all its channels at the same age, and
   a weekly summary (in the app and by e-mail).
6. **Assistant tools (MCP):** compare, growth of a post, best times, scorecard.
7. **Next episode link.** With a playlist and a text for the link, the video
   published before this one in the playlist gets the link in its description.
8. **First comment on YouTube**, written after the video was processed.

## Decisions

- **Whole days (assumption).** The late numbers exist per Pacific day only. An
  age gets the days from the publication to the day the age was reached, both
  whole. 6 hours has no late numbers.
- **When (assumption).** 96 hours after the age: the last whole day plus the
  72 hours YouTube is behind. Until 10 days after that it is tried again when
  a report is missing, then the age keeps what it has.
- **The click rate is averaged by impressions.** The documentation calls it a
  percentage and defines it as clicks divided by impressions, without a scale. A
  ratio never passes 1: the first file of any channel with a higher value says
  that YouTube sends percentages, and it is remembered for all of them. Look at
  the first real number after the Reporting API is turned on.
- **A post on several channels is one episode by `Post.batchId`** (posts created
  together). Posts created one by one are episodes of their own. `Post.group`
  is per channel and cannot be used.
- **Score:** the views of an episode divided by the sum of the medians of the
  same channels at the same age. 1 is a usual episode, whatever the channels.
- **First comment and link are YouTube settings, not `comment()`.** The editor
  hides extra posts for YouTube today and keeps them; with `comment()` the ones
  of already scheduled posts would be published, and a refused comment would turn
  a live video into a failed post. As settings they follow the playlist and the
  captions: a refusal is a note on the published post, and a Set carries them.
- **The previous video is the public one of the same channel that came out right
  before the new one**, by the publication dates YouTube gives, so the order of the playlist does not matter. Two episodes planned for the
  same minute can be published the other way round when the second file is
  smaller; they are linked as they came out (**accepted**, plan them apart). A video whose
  spoken language is not set, while the new one has none either, is left alone:
  YouTube would set it to en-US with the update.
- **Nothing is written on a video that is not public.**
- **Weekly summary:** Mondays from 06:00 UTC, episodes that reached their first
  day between the last two Mondays at 06:00 UTC, once per organization and week, through the
  existing "info" e-mail preference. English, like every other notification.

## Alternatives not taken

- Keeping the early watch time and marking it as preliminary: a wrong number in a
  comparison misleads more than a missing one.
- Asking the reach reports for every post: one file has all the videos of the
  channel, so a read day is kept in Redis for the other posts.
- A new page for the scorecard: it is the first entry of the analytics page.
- Pinning the first comment: the API has no way to do it.

## Acceptance examples

- A post of 24 hours is captured without watch time; at 120 hours the row has
  watch time, impressions and the curve, and `completedAt` is set.
- A channel whose platform has no late numbers is complete at once.
- A reach file that is not there yet leaves the row waiting: the late numbers
  that exist are added at once, the rest is asked for once a day. After 10 days
  the row is complete with what it has.
- A failed link, comment or report never changes the state of a live video.
- A finalize that runs twice adds one link and one comment.
- Two episodes that wait for YouTube at the same time are linked in the order
  YouTube published them, whichever is ready first.
- An episode that is removed and published again replaces its old link.
- A failed test leaves the new image without a tag.

## Setup the owner has to do

Turn on the **YouTube Reporting API** in the Google Cloud project of the YouTube
client (the scope is already granted). Without it everything else works and the
impressions stay empty.
