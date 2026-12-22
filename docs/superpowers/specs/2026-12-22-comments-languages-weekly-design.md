# Comment inbox, video languages and a weekly comment

Status: accepted by delegation (ideas 3, 4 and 6 picked on 2026-12-22). Choices marked **call** are the implementer's.

## Intent

Three jobs that cost time every week: answering comments on several platforms, making a video understandable outside its own language, and reading out of the numbers what to try next. The organization's own Claude key writes, a person decides.

Non-goals: other platforms than the ones named, answering without a person, hiding or deleting comments, direct messages, dubbing, a place in the public API or MCP.

Anti-goals: a reply or a translation nobody saw going out; a comment of a stranger making the assistant do something; a summary that stays away because Claude did.

## Approaches

**Where comments live.** (1) A table filled by a job: history and a "done" mark, but texts and names of strangers kept in our database, and to be deleted with them. (2) Read from the platform when the page opens, kept five minutes in Redis. **Picked: 2.** No schema change; "answered" is read from the thread itself, so an answer written on the platform counts too.

**How a long translation runs.** (1) A background job with stored results. (2) The page sends the captions in parts of 25 lines and shows how far it is; nothing is stored before the user saves it. **Picked: 2.** One part fits in the minute the proxy waits.

**What the model gets of the captions.** (1) The SRT file. (2) The numbered lines without their times. **Picked: 2.** Times cannot change, and a missing line is noticed.

## Behavior

### W Weekly comment
- The Monday summary gets a short paragraph after its numbers: what stood out, where viewers left, one thing to try next. It is written in the language of the titles.
- Claude gets the five best posts of the week: title, views, how they compare with the usual, likes, comments, shares, and for a video with a retention curve how many still watched along it next to what is usual for the channel (left out under three videos). It is told to claim nothing the numbers do not show.
- No key, no room in the limit, any error: the summary goes out as it does today.
- **Call:** no switch of its own. The settings card says that the summary uses the key.

### L Languages
- On a published YouTube video in the calendar, "Add languages" next to "Upload captions". The provider decides who has it (`addVideoLanguage`), not a name in the code.
- The window reads title, description, their language and the languages already there from YouTube, so a title changed in YouTube Studio counts. Captions come from the post, else from the video (never the automatic ones), or from a chosen .srt file. Without captions only the texts are translated.
- The user picks languages, sees and edits every translation (the captions as one SRT text), then saves. Nothing is sent to YouTube before that.
- Links have to come back unchanged, every caption line has to come back once: otherwise the part counts as failed (`ai_failed`). The window tries a part up to three times and keeps the finished ones, so "Translate" again only does what is missing.
- Saving adds to the languages of the video and keeps the others. A language that is there gets its new title and description; its captions stay as they are ("already has captions").
- YouTube needs the language of the original texts. A video without one gets the one shown in the window. One that has it keeps it: the field is read-only, and texts in that language are refused, they would replace the original.
- A language the video has with a region (`pt-BR`) gets its new texts there, not a second entry (`pt`).
- Title over 100 characters or description over 5,000 bytes: shown in the window, saving is not possible.

### C Comments
- A page "Comments": the newest comments of all YouTube, Facebook and Instagram channels in one list, newest first, with the post, the replies and a link. YouTube: the newest 100 threads of the channel. Facebook and Instagram: the newest 25 comments on each of the newest 25 posts. Of a thread with more than 100 replies only one page is read, so it can be shown as unanswered.
- Answered = the last message of the thread is the channel's own. The list starts with the unanswered ones that can be answered; filters for the channel and for all.
- A channel that cannot be read is named above the list with the reason, the others are shown.
- "Draft" writes a reply for one comment, "Draft for these" for the first ten without one. A line above the list says how replies should sound ("samimi, sen diye"); it stays in the browser.
- A draft is text in a field. Only the user's click on "Send" publishes it. A draft with a link in it is dropped.
- Claude gets the comment, the replies and the title of the post, never the name of the person. The drafting call has no tools.
- **Call:** platform comments are not given to the assistant of the Agent menu. It can publish and delete, and these are texts of strangers.
- Nobody answers twice by accident. A reply is sent once (`fetchOnce`), never again by itself. When the platform does not say whether it kept the reply, the person is told to look at the post first (`reply_unknown`), and only this person can send again without `already_answered`. A channel that fails while the list is read again keeps the comments that are shown. A reply somebody else sent since the list was read is refused with `already_answered`, also when both are sent at the same moment; it is known for a day. The person can send again after that message, for example when the other reply is deleted by now.
- A channel gets 40 seconds to answer, then the others are shown without it.

### A All three
- Only with the organization's own Claude key and its default model, within the monthly limit. The codes are the ones of the assistant (`ai_not_configured`, `ai_budget_reached`…).
- The answer is JSON of a fixed shape, checked before it is used. The log line of a call names what it was for.

## Permissions and quota
- Nothing new is asked for: YouTube `youtube.force-ssl`, Facebook `pages_read_user_content` and `pages_manage_engagement`, Instagram `instagram_manage_comments` are in today's list. A Facebook channel connected before that is offered a reconnect on the page.
- YouTube gives 10,000 units a day: opening the comments costs 3 and one more for every thread with more replies than YouTube includes (at most about 100, at most once in five minutes for a channel), a reply 50, a language with captions about 500, reading the captions of a video 250.

## Evidence
Unit tests per provider method, service and prompt check; end to end against stand-ins for the platforms and the Claude API. Not possible here: the real platforms and the real API.
