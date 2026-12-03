# Wedding Picture Uploader

A TanStack Start application using React, TypeScript, TanStack Router, TanStack Query, Tailwind CSS, PostgreSQL, Drizzle ORM, and Garage (S3-compatible) photo storage.

Guests continue to enter their first name, which is matched against the existing guest list without regard to case. The existing `guest` localStorage entry remembers their login. Clerk is not used. The guest and `guest-image` tables and the `/api/guest/validate` and `GET /api/images` endpoints are preserved. Photos are uploaded through `POST /api/photos` (see [Photo storage](#photo-storage)).

## Local development

Use Bun **1.4.4**, matching `.bun-version`, CI, and the Dockerfile.

```sh
bun install --frozen-lockfile
cp .env.example .env
# Set DATABASE_URL to the existing PostgreSQL database.
./start-storage.sh   # local Garage for photos (needs Docker)
bun run dev
```

Open http://localhost:3000. Database and storage credentials stay on the server.

## Photo storage

Photos are stored in the app's bucket on Herman's shared Garage, a private S3-compatible store (see deploy-core's `docs/object-storage.md`). Garage has no public hostname and is only reachable on the `platform-storage` network, so the app uploads and serves photos itself:

- `POST /api/photos` takes one photo per request with the signed-in guest's ID in `X-Guest-Id`. The format is recognised from the file's bytes (JPEG, PNG, GIF, WebP, HEIC/HEIF; anything else, including SVG, is refused). The body is streamed straight into the bucket, up to 95 MB (Cloudflare refuses larger request bodies). Photos are stored as uploaded, at full quality. The gallery row is created only once the photo is stored; if that fails, the photo is deleted. The browser uploads a selection one photo at a time, so one failure doesn't stop the rest.
- `GET /api/photos/<key>` serves a photo to anyone, like the gallery, with `immutable` caching, an ETag, `nosniff` and a sandboxing CSP.
- `POST /api/images`, which used to record any URL as a photo, now returns 405.

Configuration uses Bun's standard S3 variables: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. On Herman, deploy-core's Garage provisioning script writes them to `storage.env` (0600) in the app's directory; the host `compose.yaml` must add it as an `env_file` and join the external `platform-storage` network before this release is started.

### Moving from UploadThing (once)

Existing gallery rows still hold UploadThing URLs, which keep working until they are moved. After deploying this release on Herman:

```sh
cd /Users/kyle/platform/apps/wedding-picture-uploader
docker compose exec -T web bun scripts/copy-uploadthing-photos.ts
```

For each row with an UploadThing URL it streams the photo into the bucket under its UploadThing key, compares SHA-256 of the download and a read-back, and only then points the row at `/api/photos/<key>`. It is safe to re-run and exits non-zero if any photo failed. Once it reports `0 failed`, the UploadThing app and token can be retired.

## Database migrations

The schema is in `src/server/db/schema.ts`. No guest or photo columns were changed during the framework migration.

For a **new, empty database**:

```sh
bun run db:migrate
```

For an **existing database created with the old `db:push` command**, adopt the initial migration once before running migrations:

```sh
bun run db:baseline
bun run db:migrate
```

The baseline command verifies the existing columns, primary keys, and guest foreign key, then records the initial migration in Drizzle's migration journal. It preserves guest and photo rows and refuses a schema mismatch or conflicting migration history. Use a database backup and resolve any reported mismatch before proceeding. Run it only against the original schema; an installation that already uses migrations does not need baselining.

For subsequent schema changes:

```sh
bun run db:generate --name describe_the_change
# Review and commit the generated SQL and metadata in drizzle/.
bun run db:migrate
```

## Build and run

```sh
bun run build
bun run start
```

The build does not require application secrets. At runtime, set `DATABASE_URL` and the `S3_*` storage variables. The Bun server serves `dist/client` assets and the TanStack Start server bundle. `HOST` defaults to `0.0.0.0` and `PORT` defaults to `3000`.

The shared Postgres.js application client allows at most **4 query connections per process**, retires idle connections after **20 seconds**, and bounds connection setup to **2 seconds** (`connect_timeout: 2`). Development reloads reuse the cached client. Health probes share a separate, short-lived **max-1** client with their existing 3-second deadline, so a saturated process plus a probe uses **5 database sessions**. Baseline and `db:migrate` use separate max-1 clients; run them with the appropriate owner credentials as before. Budget each overlapping application process separately (two saturated processes with probes can use 10 sessions), plus any owner/operational clients. This repository does not define the deployed role limits or rollout concurrency; this change does not increase either.

Postgres.js v4 retries a connection that PostgreSQL refuses for too many connections (SQLSTATE `53300`) with backoff until `connect_timeout` has passed, where v3 failed at once (the default `connect_timeout` is 30 seconds). Every client here therefore sets `connect_timeout: 2`, so a request hitting a connection limit fails in about 3 seconds instead of hanging: the application, health probe, baseline and test clients set it directly, and `db:migrate` sets `PGCONNECT_TIMEOUT=2` for the client drizzle-kit creates.

`GET /healthz` is answered by the Bun server before the app. It returns `{"ok":true,"revision":"<sha>"}` with `Cache-Control: no-store` once `SELECT id FROM guest LIMIT 0` succeeds, and `503 {"ok":false}` if the database doesn't answer within 3 seconds. Every response carries `X-Wedding-Picture-Uploader-Revision`, taken from `WEDDING_PICTURE_UPLOADER_REVISION` (a Docker build argument, defaulting to `development`). The image's `HEALTHCHECK` uses the same endpoint.

For Docker:

```sh
docker build -t wedding-picture-uploader .
docker run --rm -p 3000:3000 --env-file .env wedding-picture-uploader
```

Run database baselining/migrations once from a checkout with development dependencies before deploying the new application image. Startup does not change the database. Keep using the existing PostgreSQL infrastructure.

## Verification

```sh
bun run typecheck
bun run build
bun run format:check
```

Database and browser tests require an explicitly configured **disposable local database whose name ends in `_test`**. Migration tests reset its `public` and `drizzle` schemas. Never use a database containing real guest data. For example:

```sh
docker run --detach --rm --name wedding-uploader-tests \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=wedding_test \
  -p 127.0.0.1:55463:5432 postgres:18.6-alpine
export TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55463/wedding_test
bun run test
bunx --no-install playwright install chromium
bun run test:e2e
docker stop wedding-uploader-tests
```

`bun run test` runs every non-browser test: migration adoption, data preservation, refusing schema drift, the `/healthz` database probe, application connection limits/reuse/idle retirement, and the application client failing fast (`53300` within 5 seconds) when a role connection limit refuses it. The connection tests load the actual exported Drizzle client and count its sessions in PostgreSQL under concurrent query and health load; the max-1 test observer is excluded from the app budget. The Playwright suite builds and starts the production application on port 3190 and checks desktop and mobile layouts, guest login and persistence, gallery navigation, uploads, and failure paths against real PostgreSQL. It creates and removes only its own fixture guest and photos. Uploads go to a disposable local Garage that `bun run test:e2e` starts with `./start-storage.sh` (Docker required) unless `S3_ENDPOINT` is set; nothing is stubbed. With `./start-storage.sh` running, `TEST_S3_ENDPOINT=http://127.0.0.1:3900 bun run test` also runs the storage and UploadThing copy tests against it.

CI runs the same checks with Bun 1.4.4 and PostgreSQL. Browser reports are in `playwright-report/`; traces and screenshots are in `.artifacts/tanstack-migration/test-results/`.
