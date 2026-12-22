# Publishing Reliability Implementation Plan

**Goal:** Hear about publishing problems in time, retry without duplicates, compare episodes at the same age.

**Architecture:** Activity bodies and new Temporal workflows (no deployed workflow changes), optional provider methods for platform behavior, two additive schema changes, endpoints on the existing controllers.

**Tech stack:** NestJS, Temporal, Prisma 6.5, Redis, Vite React, SWR, Jest 29.

**Spec:** `docs/superpowers/specs/2026-12-22-publishing-reliability-design.md`

**Execution:** native, in this session, test first. No commit until the user asks for one.

## Global constraints

- `L` = `libraries/nestjs-libraries`. Controller >> Service >> Repository, no raw SQL, no platform name in generic files.
- Never edit an existing file under `apps/orchestrator/src/workflows` except `index.ts`; never change activity parameters.
- New interface text exists in `en` and `tr`; `en/translation.json` is edited as text (it holds duplicate keys).
- The user's two uncommitted quote changes stay.

## Review focus

1. An unmapped publish error that later succeeds must not send `post.failed`.
2. Two parallel requests with one `Idempotency-Key` must create one set of posts.
3. A network error in a preflight check must not notify or flag the channel.
4. A failing metric of one video must not empty the whole channel list.
5. A schema that needs a missing column must still stop the start.

## Tasks

- [x] **1 Notes (R2).** `youtube.provider.ts`, `facebook.provider.ts`; specs beside them. Helpers return `string | undefined`; `finalizePost`/`checkPostStatus` return `note`.
- [x] **2 Webhooks (R3).** Schema `Webhooks.events String[]`, `Webhooks.secret String?`; `WebhooksService.start(event, orgId, integrationId, payload, runId)`, `deliver(...)`, `createSecret(orgId, id)`; workflow `sendWebhookWorkflow`; activity `WebhookActivity`; `PostActivity.changeState`/`sendWebhooks` call the service; `POST /webhooks/:id/secret`; interface.
- [x] **3 Preflight (R4).** `SocialProvider.checkChannel?(accessToken, integration): Promise<string | true>`; `PostsService.preflightPosts(cursor?)`; workflow `postPreflightWorkflow`; registration.
- [x] **4 Public API (R5).** `PostsService.createPostOnce`, `movePost`; `SetsService.applySet`; DTO `ChangePostDateDto`; HTTP spec.
- [x] **5 Channel videos (R6).** `channelVideos` in the YouTube, Facebook and Instagram providers.
- [x] **6 History (R7, R8).** Model `PostMetrics`; `PostMetricsRepository`, `PostMetricsService` (`capture`, `history`, `compare`, `bestTimes`); workflow `postMetricsWorkflow`; endpoints; interface cards.
- [x] **7 Start on a newer database (R9).** `var/docker/prisma-push.mjs`, `package.json` `pm2-run`; rehearsal against a real PostgreSQL; `docs/engineering/rollback.md`.
- [x] **8 Health (R10).** `MonitorService`, `monitor.controller.ts`.
- [x] **9 CI gate (R1).** `.github/workflows/ygt-image.yml`.
- [x] **10 Verification and review.** Full suites, type checks, build, end-to-end run on a local stack, convention check by a second agent, `standards-reviewer`, fixes.
