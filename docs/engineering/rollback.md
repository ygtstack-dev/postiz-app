# Going back to an older image

The image is replaced as a whole: `ghcr.io/ygtstack-dev/postiz-app:ygt-<commit>`. The digest of every image is in the summary of its "ygt image" run. An image without a tag did not pass its tests, `ygt-cache` only speeds up the next build: deploy neither.

## What happens at the start

`var/docker/prisma-push.mjs` compares the database with the schema of the image before the apps start:

| Database | Result |
| --- | --- |
| Same or older than the image | It is brought to the schema of the image, the apps start |
| Newer: it only has more tables, columns or indexes | Nothing that holds data is removed, the apps start. The log lists what was kept |
| The image needs something the database lacks and cannot get without losing data | The start stops, nothing is changed. The log lists what is needed |
| Not reachable | The start stops |

## Steps

1. Take the digest of the image you go back to.
2. Make a database backup. Going back removes no data (tables and columns that are still empty may go, the next upgrade makes them again), the backup covers what the older version writes afterwards.
3. When that image is older than the merge of v2.31.0 (24 December 2026), revoke the connections that are limited to a single platform (`/mcp-oauth-dynamic-<platform>`, `/mcp-oauth-claude-<platform>`). The older image does not know the limit, their tokens would open every channel and the public API. The apps have to be connected again after the next upgrade:

   ```sql
   UPDATE "OAuthAuthorization" SET "revokedAt" = now()
   WHERE "platform" IS NOT NULL AND "revokedAt" IS NULL;
   ```

4. Deploy that digest.
5. Ask `GET /api/monitor/health` until it answers 200 (see [publishing-api.md](publishing-api.md#health)).

Scheduled posts stay in Temporal. A workflow type that the older image does not know (`sendWebhookWorkflow`, `upcomingPostsWorkflow`, `postMetricsWorkflow`, `chatNotificationsWorkflow`, `clippingWorkflowV2`) waits and goes on after the next upgrade.

## Images built before this script

An image up to `ygt-f314cfdfa2a3` runs `prisma db push` itself and stops on a newer database. Start it without that step by overriding its command:

```sh
sh -c "nginx && pnpm run --parallel pm2 && pm2 logs"
```

Remove the override with the next upgrade, otherwise its new columns are never created.

## Rule for schema changes

A new column has a default or is nullable, so an older image can still insert rows. A column that limits what somebody may do needs a step above as well: an older image does not read it and gives full access. Removing or renaming a column takes two releases: the first one stops using it, the second one removes it.
