# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `curl -f http://localhost:9000/minio/health/live` — expect status `200`
- **Buckets:** `docker compose ps -a minio-setup` — expect `Exited (0)`; it creates the buckets and ends

`docker compose up -d` also starts `video-worker`. It restarts by itself until the dependencies are installed, and needs the migrations to process videos.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Create or update the schema (synchronize is disabled)
docker compose exec nestjs-api npm run migration:run

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — consumer of the video queues (`npm run start:worker`), no port. It has no watch mode: run `docker compose restart video-worker` after changing its code
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `redis` — Redis 7.4 used by BullMQ. It has no password, so it is only reachable inside the Compose network
- `minio` — S3-compatible storage, API on port `9000`, console on `9001` (both only from this machine), user `streamtube`, password `streamtube-secret`
- `minio-setup` — creates the private buckets `streamtube-videos` and `streamtube-videos-test`, then exits
- `mailpit` — local SMTP on port `1025`, web UI on `8025`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker                     # Video worker (already run by the video-worker service)
npm run migration:run                    # Apply pending migrations
npm run openapi:export                   # Regenerate openapi.json after changing the API contract

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database, bucket and queue prefix. Both Jest configs set `maxWorkers: 1`, so they already run serially. Never run `npm test` and `npm run test:e2e` at the same time:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

The suites need `db`, `mailpit`, `minio` and `redis` running. They never touch development data: `test/setup/test-env.ts` points them to the `streamtube_test` database, the `streamtube-videos-test` bucket and the `streamtube-test` queue prefix, and `test/setup/global-setup.ts` recreates that database with the migrations and empties that bucket.

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles` with `test/setup/test-env.ts` — loads `.env` inside the Jest process and switches to the test database, bucket and queue prefix. Without it, `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined, and the suites would erase development data.
- `globalSetup` with `test/setup/global-setup.ts` — recreates the test database, runs the migrations and empties the test bucket.
- `maxWorkers: 1` — the suites share the test database, bucket and queue.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- `InfrastructureModule` holds configuration, TypeORM and BullMQ connections, shared by the two entry points: `AppModule` (API, `src/main.ts`) and `WorkerModule` (worker, `src/worker.ts`)

## Videos

Upload, processing and delivery of videos. Decisions in `docs/decisions/technical-decisions-phase-03-videos.md`; full contracts in `docs/phases/phase-03-videos/phase-03-videos.md`.

| Module | Responsibility |
|--------|----------------|
| `src/videos/` (`VideosModule`) | `Video` entity (belongs to a channel), endpoints, upload, delivery and the queue producer |
| `src/storage/` (`StorageModule`) | Only place that talks to S3/MinIO: multipart upload, objects and presigned URLs |
| `src/video-processing/` (`VideoProcessingModule`) | FFmpeg, queue consumers and reconciliation. Imported **only** by `WorkerModule`, never by the API |

### Endpoints

| Endpoint | Access | Result |
|----------|--------|--------|
| `POST /videos` | Authenticated | Creates the draft and opens the upload |
| `GET /videos/{publicId}/upload` | Owner | Status and parts already stored |
| `POST /videos/{publicId}/upload/part-urls` | Owner | Presigned `PUT` URLs, up to 100 per call |
| `POST /videos/{publicId}/upload/complete` | Owner | Assembles the file and enqueues the processing (`202`) |
| `GET /videos/{publicId}` | Public | Details of a `ready` video |
| `GET /videos/{publicId}/stream` | Public | `302` to storage, which answers `Range` with `206` |
| `GET /videos/{publicId}/download` | Public | `302` to storage, as an attachment with the original name |

Another user's video and a video that is not `ready` answer `404`. These routes use `@SkipThrottle()`.

### Rules

- Video bytes **never** go through the API: clients send 64 MiB parts to presigned URLs and read from presigned URLs. Limit of 10 GiB, only `video/mp4` and `video/webm`
- Responses expose `public_id`, never the internal `id`, `storage_key` or `upload_id`
- Status: `draft` → `processing` → `ready` or `error` (with `failure_reason`). Change it only through the transitions of `VideosService`, which check the current status
- PostgreSQL holds the state; jobs carry only `videoId`. Consumers must be safe to repeat
- Two endpoints for the same storage: `S3_ENDPOINT` is used by API and worker inside Docker, `S3_PUBLIC_ENDPOINT` is the address signed for clients

### Queues

| Queue | Job | Consumer | Behavior |
|-------|-----|----------|----------|
| `video-processing` | `process-video` | `VideoProcessor` | Job ID is the video ID; 3 attempts with exponential backoff; unsupported media is not retried |
| `video-reconciliation` | `reconcile-videos` | `VideoReconciliationProcessor` | Every 60 seconds, moves on videos stopped for more than 60 seconds |

Variables (`.env.example`): `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
