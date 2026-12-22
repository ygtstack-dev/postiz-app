# Claude API for the assistant

Status: accepted by delegation (asked for on 2026-12-22: direct API support, only Claude for now, a choice of model, access to all the data, a monthly cost limit). Choices marked **call** are the implementer's.

## Intent

The assistant (the "Agent" menu, and the assistant of the post editor) runs on OpenAI with a key in the server's environment. An organization can now give its own Claude API key, pick the model, ask about anything Postiz holds, and never pay more in a month than it decided.

Non-goals: other providers, pictures and videos, the texts of autopost, server-side model fallbacks, changing which tools MCP clients see.

Anti-goals: an answer that hangs without a reason; a bill above the limit; the key leaving the server.

## Approaches

**Where the cost is counted.** (1) After each answer from the assistant's own usage report: misses thread titles, retries and stopped answers. (2) Around the model object itself, the one place every call passes. **Picked: 2.**

**How the limit holds.** (1) Read what was spent, then call: parallel calls pass together. (2) Book the most a call can cost with one conditional update before it starts, correct it afterwards. **Picked: 2.**

**Where the key lives.** (1) Environment: one key and one limit for every organization, a restart to change it. (2) Settings, per organization, encrypted like the other keys Postiz stores. **Picked: 2.**

**All the data.** (1) A tool per kind of data: about ten more tools in every prompt. (2) One read-only tool with a `type`, next to the existing ones. **Picked: 2.**

## Behavior

### C1 Settings
- `GET /settings/ai` (every member): `configured`, `hasKey`, `model`, `monthlyLimit`, `spent` and the `models` with their prices. The key is never returned.
- `PUT /settings/ai` (admins): `apiKey` (optional once there is one), `model`, `monthlyLimit` (whole US dollars, 1 to 1,000; **call:** always required, the form starts at 20). A new key or another model is first checked with Claude's free models endpoint. A refused key: 400 `ai_key_refused`; a model the key cannot use: 400 `ai_model_unavailable`; Claude not reachable: 503 `ai_unavailable`; no key given and none stored: 400 `ai_key_missing`. Nothing is saved then.
- `DELETE /settings/ai` (admins) removes the key. What was spent stays, so a key added again in the same month does not start from zero.

### C2 Model
- Claude Opus 5.6 (default), Sonnet 5.6, Haiku 5.5, Fable 5.2. Settings holds the default; the assistant's screen has a selector for the chat. An unknown model in a request falls back to the default.
- An organization without a key keeps today's assistant. Only the order of its instructions changed: the time comes last, so a provider can cache what stays the same.
- A saved model that is not offered any more counts as the default.

### C3 Monthly limit
- Before each call the most it can cost is booked: prompt size (one token for every two bytes, at the cache-write price) plus the longest answer allowed (16,000 tokens). No room left: the call is not made and the user is told `ai_budget_reached`.
- After the call the booking becomes the real cost, from the token counts Claude reports and the prices in the code (checked 2026-12-22).
- A call Claude refused before it started costs nothing. A call that broke or was stopped halfway keeps the whole booking: Claude bills what it had written, and the count for it never arrives. Too much is counted then, never too little.
- The month is the calendar month in UTC. A lower limit works at once.
- A question with a file or a picture in it is not sent (`ai_file`): Claude loads it by its address, so its cost is not known before. The assistant itself only sends text, media goes in as an address in the text.
- Known limit: a prompt denser than one token for two bytes can end a few cents above the limit, once. The limit covers what Postiz sends with this key, not other uses of the same key.

### C4 Data
- `organizationDataTool`: sets, signatures, tags, comments on the posts, notifications, autoposts, webhooks, automations, plugs, connected third-party services, settings. `channelVideosTool`: every video of a channel, also those not posted with Postiz. `postActivityTool`: the clicks on the links of one post and what its automation answered. The other data (channels, posts, media, numbers) already has its tools.
- A chat is shared by the whole organization, as before, so the assistant only reads what every member may see. The team list is for admins, so it stays out.
- Texts of strangers (comments of visitors on a preview, comments and messages on the social networks) are marked as such, and the instructions say that only the user in the chat can ask for something to happen. **Open:** publishing and deleting still rest on the assistant asking first; an approval the server enforces would be stronger.
- Never in an answer: tokens, keys, secrets, more than the host of a webhook or a feed, e-mail addresses.
- Read-only, always limited to the organization of the signed-in user.
- **Call:** these tools exist only in the in-app assistant of an organization with its own Claude key. MCP clients (`ask_postiz` too) and the OpenAI assistant keep what they have: giving them more data is a separate decision.

### C5 What the user sees
- Neither a Claude key nor an OpenAI key: the assistant's screen says so and links to Settings; the endpoints answer 400 `ai_not_configured` instead of hanging.
- Errors appear above the input in the user's language: limit reached, key refused, no credit on the Claude account, rate limit, refused answer, model not available, Claude unavailable, anything else (`ai_failed`). The assistant of the post editor shows them as a short notice.

### C6 Record
One log line per call: organization, model, tokens, cost, time, outcome, for a failed one the code and the status. Never the prompt, the answer, the key or Claude's own message.

## Notes
- Opus 5.6 and Fable 5.2 need the 30-day data retention of the Claude account.
- Server-side fallbacks are left out: the fallback model has other prices, so the booking would no longer be an upper bound.
- Thinking blocks belong to the exact conversation before them, and the assistant's instructions change on every message: blocks that no longer match are dropped instead of failing the request.

## Evidence
Unit tests: price table (Haiku's higher price above 100,000 tokens too), booking, settling, each way a call can end, two calls at once, key never returned, tools without secrets, tool visibility. End to end against a stand-in for the Claude API: whole chat, tool call, limit, refused key, refused answer. Not possible without a real key: the real API.
