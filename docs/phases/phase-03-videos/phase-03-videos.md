---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-30T13:23:52-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-30T13:23:44-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T13:23:44-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the backend for uploading videos of up to 10GB straight to object storage, processing them automatically in a separate worker (duration, metadata and thumbnail), and serving them through a unique URL with streaming and download.

---

## Step Implementations

### SI-03.1 — Preparar Dependências, Configuração e Serviços Docker

**Description:** Adds the libraries, configuration namespaces and Compose services the phase depends on, with nothing simulated.

**Technical actions:**

1. Install `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.6`, `@aws-sdk/client-s3@^3.1199.0` and `@aws-sdk/s3-request-presigner@^3.1199.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`)
2. Create `src/config/storage.config.ts` and `src/config/queue.config.ts` with `registerAs`; extend `src/config/env.validation.ts` and `.env.example` with `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT` and `QUEUE_PREFIX`
3. Add to `compose.yaml` the services `minio`, `minio-setup` (creates the private development and test buckets and exits) and `redis` (append-only persistence), with healthchecks and named volumes (per `phase-03-videos/TD-04`)
4. Install `ffmpeg` in `Dockerfile.dev` (per `phase-03-videos/TD-06`)
5. Isolate the tests from the development environment: exclusive database (recreated and migrated before each run), bucket and queue prefix, so that a running worker never touches test data; run both suites serially by configuration

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: storage and queue variables — required credentials, defaults, invalid address | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` leaves `db`, `minio` and `redis` healthy, and `minio-setup` exits with code 0
- An unsigned `GET` on any object of the bucket returns 403
- Running the test suites with the development worker active changes no row of the development database
- Starting the application without `S3_ACCESS_KEY` or `S3_SECRET_KEY` fails with a validation error that names the variable
- `ffmpeg -version` and `ffprobe -version` run inside the application container

---

### SI-03.2 — Criar Módulo de Storage

**Description:** Isolates every call to the object storage behind one service, which knows nothing about videos.

**Technical actions:**

1. Create `src/storage/storage.service.ts` with an internal client (`S3_ENDPOINT`) and a signing client (`S3_PUBLIC_ENDPOINT`), both with `forcePathStyle` and `requestChecksumCalculation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`)
2. Implement the multipart operations: create, sign part with signed `content-length`, list parts, complete and abort. List and complete translate `NoSuchUpload` into an explicit "no upload" result; any other error propagates (per `phase-03-videos/TD-02`, `phase-03-videos/TD-09`)
3. Implement the object operations: size of an object (`null` only when storage answers not found), write from memory, sign an internal `GET` and sign a client `GET` with an optional download name
4. Create `src/storage/storage.module.ts` exporting `StorageService`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration against real MinIO: full multipart cycle, wrong part size, missing upload, ranges, CORS preflight, download name | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- A `PUT` on a signed part URL with exactly the signed size returns 200; with any other size returns 403
- A CORS preflight for `PUT` from another origin is accepted for a signed part URL
- An object assembled from two parts has the sum of their sizes and the same bytes
- A signed `GET` with `Range: bytes=0-99` returns 206 with 100 bytes and `Content-Range`
- A signed download returns `Content-Disposition: attachment` with the given name, including names with accents and quotes

---

### SI-03.3 — Criar Entidade Video e Migration

**Description:** Persists videos linked to their channel, with the states and constraints of the Data Model.

**Technical actions:**

1. Create `src/videos/entities/video.entity.ts` with the columns, enums and indexes of `### Data Model`, and the inverse `videos` relation in `Channel`
2. Generate the `CreateVideos` migration with the TypeORM CLI and check that `down` also drops the enum types
3. Create `src/videos/videos.module.ts` registering `Video` in `TypeOrmModule.forFeature`
4. Delete `videos` before `channels` in `cleanAllTables`, and add `Video` to the entity lists of the existing suites that load `Channel`
5. Extend `src/database/migrations.integration-spec.ts` to three migrations, keeping the existing proof that the auth token migration reverts

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: defaults, unique `public_id`, required channel, `size_bytes` above 32 bits as a number | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: apply and revert | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Inserting a video with only the required columns stores it as `draft`
- Inserting two videos with the same `public_id` violates the unique constraint
- Inserting a video for a channel that does not exist violates the foreign key
- Running all migrations on an empty database creates `videos`; reverting the last one removes the table and its enum types

---

### SI-03.4 — Criar VideosService

**Description:** Owns every read and write of the `videos` table, so that status rules live in a single place.

**Technical actions:**

1. Create `src/videos/public-id.util.ts` — 8 random bytes in base64url (per `phase-03-videos/TD-07`)
2. Add `findByUserId` to `ChannelsService`, keeping channel queries in the channels module
3. Create `src/videos/videos.service.ts` with draft creation that retries with a new ID only when the `public_id` constraint is violated
4. Add the owner query (`JWT.sub` → channel → video) and the public query (`ready` only), both throwing `VideoNotFoundException`
5. Add the transitions of `### Data Model` as conditional updates that report whether they were applied, and the query for videos that stopped moving

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: length and alphabet | `src/videos/public-id.util.spec.ts` |
| `VideosService` | Unit: retry on `public_id` collision, other errors propagate | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: queries, every transition, concurrent transitions | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: DB contract | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** SI-03.3

**Acceptance criteria:**

- Two concurrent attempts to move the same draft to `processing` — exactly one is applied
- Moving a `ready` or `error` video to any other status changes nothing
- Looking up another channel's video as owner gives the same result as an unknown ID
- A video marked `ready` has status, duration, metadata and thumbnail key saved together

---

### SI-03.5 — Criar Fila de Processamento

**Description:** Gives the producer side of the queue to the application, separate from any consumer.

**Technical actions:**

1. Extract the global configuration of `AppModule` (`ConfigModule`, `TypeOrmModule`) to `src/infrastructure.module.ts` and add `BullModule.forRootAsync` there, so that API and worker share it without duplication (per `phase-03-videos/TD-05`)
2. Create `src/videos/video-processing.queue.ts` — adds `process-video` with `jobId = videoId`, 3 attempts and exponential backoff from 5 seconds; removes completed jobs, keeps failed ones (per `phase-03-videos/TD-09`)
3. Expose in the same class the situation of a video's job, for the reconciliation
4. Make the producer fail fast when Redis is unavailable, instead of holding the HTTP request
5. Register the queue in `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingQueue` | Integration against real Redis: options, deduplication, job situation, unavailable Redis | `src/videos/video-processing.queue.integration-spec.ts` |
| `VideosModule` | Unit: compilation | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.1, SI-03.3

**Acceptance criteria:**

- Enqueueing the same video twice leaves one job in the queue
- Enqueueing with Redis unavailable fails in less than 5 seconds
- Starting the API does not consume jobs — an enqueued job stays waiting
- `npm run openapi:export` still finishes on its own

---

### SI-03.6 — Iniciar e Acompanhar Upload

**Description:** Creates the draft together with the multipart upload, signs parts and reports what is already stored.

**Technical actions:**

1. Create `src/videos/upload-geometry.util.ts` — number of parts and exact size of each part from the total size (per `phase-03-videos/TD-02`)
2. Create `src/videos/video-uploads.service.ts` with the start: open the multipart upload, save the draft and abort the multipart upload when saving fails
3. Add the signing of a batch of parts, restricted to drafts and to existing part numbers
4. Add the upload state, counting only parts with the expected size and answering `UPLOAD_EXPIRED` when neither upload nor object exists
5. Create the exceptions of `### Error Catalog` in `src/videos/videos.exceptions.ts`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `upload-geometry.util` | Unit: 1 byte, exact multiple, multiple plus one, 10 GiB | `src/videos/upload-geometry.util.spec.ts` |
| `VideoUploadsService` | Integration against real PostgreSQL and MinIO: start, compensation, signing, resume, expiration | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.2, SI-03.4

**Acceptance criteria:**

- Starting an upload creates one `draft` in the user's channel and one open multipart upload
- When the draft cannot be saved, the multipart upload is aborted and the original error is returned; if the abort also fails, storage discards the upload later
- A file of 10737418240 bytes has 160 parts of 67108864 bytes
- After an interruption, the state lists exactly the parts already stored, and signing the missing ones allows the upload to finish

---

### SI-03.7 — Concluir Upload

**Description:** Turns stored parts into one file and hands it to the processing, tolerating interruption at any point.

**Technical actions:**

1. Implement one finalization routine in `VideoUploadsService`, used by the endpoint and by the reconciliation (per `phase-03-videos/TD-09`): list the parts; while the multipart upload exists, check that every part is stored, record `upload_completion_requested_at` and assemble the file
2. When listing or assembling answers that the upload does not exist, only then look for the object: with the declared size, the upload was already finished; without it, move the draft to `error` with `UPLOAD_EXPIRED`
3. Move the video to `processing` and enqueue it; on a video already in `processing`, only enqueue
4. Let transient storage and queue errors propagate, keeping the recorded request for a new attempt

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` | Unit: transient storage error is not an expiration; intent recorded before storage | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` | Integration: missing part, repeated and concurrent completion, assembly between the reads, lost response, expired upload and its repetition | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.5, SI-03.6

**Acceptance criteria:**

- Completing with a missing part answers `UPLOAD_INCOMPLETE` and keeps the video in `draft`
- Two concurrent completions leave one assembled object, one job and the video in `processing`
- Completing again after storage assembled the file but before the status was saved moves the video to `processing`
- Completing an upload that storage discarded moves the video to `error` with `UPLOAD_EXPIRED`; repeating the call gives the same answer
- A transient storage error during the completion leaves the video in `draft`, and the next attempt succeeds

---

### SI-03.8 — Expor Endpoints de Upload

**Route:** POST /videos, GET /videos/{publicId}/upload, POST /videos/{publicId}/upload/part-urls, POST /videos/{publicId}/upload/complete

**Test Specs:** see `nestjs-project/specs/video-uploads.plan.md`

**Description:** Publishes the upload contract to authenticated users.

**Technical actions:**

1. Create the request DTOs `create-video.dto.ts` and `sign-upload-parts.dto.ts` with the rules of `### API Contracts`
2. Create the response DTOs of the four endpoints
3. Create `src/videos/videos.controller.ts` with the four routes, `@CurrentUser()` and `@SkipThrottle()` (per `phase-02-auth/TD-08`)
4. Document each status with `@nestjs/swagger` and export `openapi.json` again (per `openapi-docs-nestjs/TD-02`)
5. Register `VideosModule` in `AppModule`

**Tests:** _(empty — controller and DTOs are covered by the E2E scenarios of the Test Specs)_

**Dependencies:** SI-03.7

**Acceptance criteria:**

- `POST /videos` with a valid body returns `201` with `public_id`, `url`, `status: "draft"`, `part_size_bytes` and `part_count`
- `POST /videos` with `size_bytes` above 10737418240, zero or fractional, or with a type other than MP4 and WebM, returns `400` with `error: "VALIDATION_ERROR"`
- The four endpoints without an access token return `401`
- The endpoints with `{publicId}` called by another user return `404` with `error: "VIDEO_NOT_FOUND"`
- `POST /videos/{publicId}/upload/part-urls` with a part number above `part_count` returns `400` with `error: "INVALID_PART_NUMBER"`
- `POST /videos/{publicId}/upload/complete` after every part was sent returns `202` with `status: "processing"`; before that returns `409` with `error: "UPLOAD_INCOMPLETE"`
- More than 10 calls in one minute to the upload endpoints are not answered with `429`

---

### SI-03.9 — Extrair Metadados e Thumbnail

**Description:** Runs FFmpeg safely over a file sent by an untrusted user, knowing nothing about queue or database.

**Technical actions:**

1. Create `src/video-processing/media-tool.util.ts` — runs a binary with an argument array, time limit and output size limit, killing the process when either is exceeded (per `phase-03-videos/TD-06`)
2. Create `src/video-processing/media-inspector.service.ts` — `ffprobe` with format and protocol allowlists, returning duration and metadata; invalid data, a container other than the declared one, no video stream or no duration become `UnsupportedMediaError`. WebM is a subset of Matroska, so it is recognized by the codecs it allows (VP8, VP9 or AV1; Vorbis, Opus or no audio), not by the document type
3. Add the thumbnail: frame at 10% of the duration, at most 1280px wide, JPEG on stdout; an empty output is an error

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `runMediaTool` | Integration with real processes: output, exit code, time limit, output limit | `src/video-processing/media-tool.util.integration-spec.ts` |
| `MediaInspectorService` | Integration with real FFmpeg and MinIO: MP4, WebM, without audio, audio only, text, disguised playlist, mismatched container | `src/video-processing/media-inspector.service.integration-spec.ts` |

**Dependencies:** SI-03.2

**Acceptance criteria:**

- A generated MP4 of 2 seconds and 320x240 gives a duration of about 2 seconds, width 320, height 240 and codec `h264`
- The thumbnail of a 1920x1080 video is a valid JPEG 1280px wide; the thumbnail of a smaller video keeps its width
- An HLS playlist sent as `.mp4` is rejected as unsupported, and the address written in it receives no request
- A process that exceeds the time limit is terminated and reported as an error

---

### SI-03.10 — Processar Vídeos no Worker

**Description:** Consumes the queue in a separate process and records the result on the video.

**Technical actions:**

1. Create `src/video-processing/video.processor.ts` — ignores a video that is not in `processing`, inspects it, stores the thumbnail and only then saves `ready`; unsupported media fails without retry (per `phase-03-videos/TD-09`)
2. Handle the `failed` event: when the job will not be retried, move the video to `error` with the matching reason
3. Create `src/video-processing/video-processing.module.ts` and `src/worker.module.ts`; only the worker imports the processors (per `phase-03-videos/TD-05`)
4. Create `src/worker.ts` — application context without HTTP server, with shutdown hooks — and the `start:worker` script
5. Add the `video-worker` service to `compose.yaml` with CPU and memory limits and automatic restart (per `phase-03-videos/TD-06`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Unit: ignored statuses, transient × permanent failure, no `ready` before the thumbnail | `src/video-processing/video.processor.spec.ts` |
| `VideoProcessor` | Integration with real PostgreSQL, MinIO, Redis and FFmpeg: success, unsupported media, exhausted attempts, database failure after the thumbnail | `src/video-processing/video.processor.integration-spec.ts` |
| `WorkerModule` | Integration: starts and closes | `src/worker.module.integration-spec.ts` |

**Dependencies:** SI-03.4, SI-03.5, SI-03.9

**Acceptance criteria:**

- A valid video in `processing` becomes `ready` with duration, metadata and a JPEG stored at `videos/{id}/thumbnail.jpg`
- A file that is not a video becomes `error` with `UNSUPPORTED_MEDIA` after a single attempt
- A video whose object cannot be read becomes `error` with `PROCESSING_FAILED` after three attempts
- When the database rejects the final update, the job is not counted as successful and the next attempt makes the video `ready`
- Processing the same job again after `ready` changes nothing

---

### SI-03.11 — Reconciliar Vídeos Parados

**Description:** Repairs videos whose flow was interrupted between storage, database and queue, without depending on the client.

**Technical actions:**

1. Create `src/video-processing/video-reconciliation.service.ts` — applies the table of `### Events/Messages` to each stopped video; a failure in one video is logged and does not prevent the others (per `phase-03-videos/TD-09`)
2. Create `src/video-processing/video-reconciliation.processor.ts` — registers the 60-second scheduler at startup and runs the service
3. Register both in `VideoProcessingModule`, on their own queue, so that a long video does not delay the reconciliation

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoReconciliationService` | Integration with real PostgreSQL, MinIO and Redis: each row of the table, recent videos untouched, failure in one video | `src/video-processing/video-reconciliation.service.integration-spec.ts` |
| `VideoReconciliationProcessor` | Integration with real Redis: scheduler registered once, scheduled job runs the service | `src/video-processing/video-reconciliation.processor.integration-spec.ts` |

**Dependencies:** SI-03.7, SI-03.10

**Acceptance criteria:**

- A `draft` with a recorded completion request and an assembled file moves to `processing` without any client call
- A video in `processing` without a job is enqueued; with a failed job it moves to `error`
- A video in `processing` whose job is waiting or active is not changed
- Restarting the worker several times leaves a single scheduler

---

### SI-03.12 — Expor Consulta, Streaming e Download

**Route:** GET /videos/{publicId}, GET /videos/{publicId}/stream, GET /videos/{publicId}/download

**Test Specs:** see `nestjs-project/specs/video-delivery.plan.md`

**Description:** Delivers ready videos to anyone with the URL, with the bytes served by the object storage.

**Technical actions:**

1. Create `src/videos/video-delivery.service.ts` — details with signed thumbnail, stream address (6 hours) and download address (1 hour, original file name) (per `phase-03-videos/TD-08`)
2. Create the response DTO of the details
3. Add the three routes to `VideosController` with `@Public()`; the redirects answer 302 with `Cache-Control: no-store`
4. Document each status with `@nestjs/swagger` and export `openapi.json` again

**Tests:** _(empty — controller and delivery are covered by the E2E scenarios of the Test Specs)_

**Dependencies:** SI-03.8

**Acceptance criteria:**

- `GET /videos/{publicId}` of a `ready` video returns `200` without an access token, with the fields of the contract and a `thumbnail_url` that returns a JPEG
- `GET /videos/{publicId}/stream` returns `302`; the address with `Range: bytes=0-1023` returns `206` with 1024 bytes
- `GET /videos/{publicId}/download` returns `302`; the address returns the original bytes with `Content-Disposition: attachment` and the original name
- The three endpoints return `404` with `error: "VIDEO_NOT_FOUND"` for a video in `draft`, `processing` or `error` and for an unknown ID
- No field of the application responses exposes the internal ID, the storage key or the upload ID; the signed URLs contain them and are opaque to the client

---

### SI-03.13 — Verificar o Fluxo Completo e Documentar

**Description:** Proves the phase with the whole stack running and leaves the documentation equal to the code.

**Technical actions:**

1. Create the E2E of the full flow: upload in parts, processing by the worker, streaming and download
2. Update `CLAUDE.md`, `nestjs-project/CLAUDE.md` and `nestjs-project/README.md` with the videos module, endpoints, queue, worker, storage and new services
3. Replace "TBD" with BullMQ/Redis in `docs/diagrams/software-arch.mermaid`
4. Add the video requests to `nestjs-project/api.http`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Upload → processing → delivery | E2E with real PostgreSQL, MinIO, Redis and FFmpeg | `test/video-flow.e2e-spec.ts` |

**Dependencies:** SI-03.11, SI-03.12

**Acceptance criteria:**

- A video sent in more than one part becomes `ready` without any call other than the ones of the contract
- With the `video-worker` container running, the same flow finishes outside the test suite
- Every file, endpoint, variable and service cited in the documentation exists in the repository

---

## Technical Specifications

### Data Model

#### Video

Table `videos`, owned by `VideosModule`.

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal; also the queue job ID (per `phase-03-videos/TD-09`) |
| channel_id | uuid | FK → channels.id, not null | Owner |
| public_id | varchar(11) | unique, not null | Random, base64url (per `phase-03-videos/TD-07`) |
| title | varchar(255) | not null | File name without extension until Phase 04 allows editing |
| status | enum `videos_status_enum` | not null, default `draft` | `draft`, `processing`, `ready`, `error` |
| failure_reason | enum `videos_failure_reason_enum` | nullable | `UNSUPPORTED_MEDIA`, `PROCESSING_FAILED`, `UPLOAD_EXPIRED`; set only with `error` |
| original_filename | varchar(255) | not null | Used as the download name |
| content_type | varchar(50) | not null | `video/mp4` or `video/webm` |
| size_bytes | bigint | not null | Declared at the start; mapped to `number` |
| storage_key | varchar(255) | not null | `videos/{id}/original` (per `phase-03-videos/TD-04`) |
| upload_id | text | not null | Multipart upload ID; never exposed |
| upload_completion_requested_at | timestamptz | nullable | Durable intent written before touching storage (per `phase-03-videos/TD-09`) |
| thumbnail_key | varchar(255) | nullable | `videos/{id}/thumbnail.jpg` |
| duration_seconds | double precision | nullable | |
| metadata | jsonb | nullable | `{ width, height, video_codec, audio_codec, bit_rate }`; `audio_codec` and `bit_rate` may be null |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | Every status change refreshes it |

**Relations:** Video → Channel (many-to-one); Channel → Video (one-to-many)
**Indexes:** unique on `public_id`; `channel_id`; `(status, updated_at)` for the reconciliation query

**Status transitions** — each one is a conditional update on the current status:

| From | To | Trigger |
|------|----|---------|
| — | draft | Upload started |
| draft | processing | Storage confirmed the complete object |
| draft | error (`UPLOAD_EXPIRED`) | Completion requested, but storage confirmed that object and upload are gone |
| processing | ready | Thumbnail stored; metadata, thumbnail key and status saved in the same update |
| processing | error (`UNSUPPORTED_MEDIA`) | File without a usable video stream or duration, or whose container is not the declared one |
| processing | error (`PROCESSING_FAILED`) | Attempts exhausted, or the worker died repeatedly on the job |

---

### API Contracts

`{publicId}` is always the `public_id`. When storage or queue is unavailable, the upload endpoints answer 500 with the framework's default body; every one of them can be repeated with the same `public_id`, except `POST /videos`, which creates a new draft. Error bodies use the inherited `{ statusCode, error, message }` envelope, except for the 401 (see Error Catalog).

#### POST /videos (SI-03.8)

Creates the draft and opens the upload (per `phase-03-videos/TD-02`).

**Request headers:**
- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**
- filename: string, required — 1 to 255 characters, without control characters
- content_type: string, required — `video/mp4` or `video/webm`
- size_bytes: integer, required — 1 to 10737418240 (10 GiB)

**Response 201:**
- public_id: string
- url: string — address of the video, `{APP_URL}/videos/{public_id}`
- title: string
- status: string — `draft`
- size_bytes: integer
- part_size_bytes: integer — 67108864 (64 MiB); every part has this size, except the last one
- part_count: integer

**Error responses:**
- 400 VALIDATION_ERROR: when the body is invalid, the type is not accepted or the size is above the limit
- 401 Unauthorized: when there is no valid access token

---

#### GET /videos/{publicId}/upload (SI-03.8)

State of the upload and of the processing, for the owner. Used to resume after a failure and to follow the status.

**Request headers:**
- Authorization: Bearer access token

**Response 200:**
- public_id: string
- status: string — `draft`, `processing`, `ready` or `error`
- failure_reason: string or null
- size_bytes: integer
- part_size_bytes: integer
- part_count: integer
- uploaded_parts: integer[] — part numbers already stored with the right size; all of them after the completion, none when `failure_reason` is `UPLOAD_EXPIRED`

**Error responses:**
- 401 Unauthorized: when there is no valid access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another channel
- 410 UPLOAD_EXPIRED: when the video is a draft and storage no longer has the upload

---

#### POST /videos/{publicId}/upload/part-urls (SI-03.8)

Signs a batch of parts. Can be repeated for parts whose URL expired.

**Request headers:**
- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**
- part_numbers: integer[], required — 1 to 100 distinct items, each at least 1

**Response 200:**
- expires_in: integer — 3600 seconds
- parts: array of
  - part_number: integer
  - size_bytes: integer — exact size the `PUT` must send
  - url: string — presigned `PUT` address in the object storage

**Error responses:**
- 400 VALIDATION_ERROR: when the body is invalid
- 400 INVALID_PART_NUMBER: when a part number is greater than `part_count`
- 401 Unauthorized: when there is no valid access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another channel
- 409 UPLOAD_ALREADY_COMPLETED: when the video is no longer a draft
- 410 UPLOAD_EXPIRED: when the video is in `error` with `UPLOAD_EXPIRED`

The `PUT` goes to the object storage, which answers in its own format: 200 on success, 403 when the size differs from the signed one or the URL expired, 404 when the upload no longer exists.

---

#### POST /videos/{publicId}/upload/complete (SI-03.8)

Assembles the file and starts the processing. Safe to repeat.

**Request headers:**
- Authorization: Bearer access token

**Response 202:**
- public_id: string
- status: string — `processing`, or the current status when the upload had already been completed. After an error, repeating the call is safe even if the status had already changed

**Error responses:**
- 401 Unauthorized: when there is no valid access token
- 404 VIDEO_NOT_FOUND: when the video does not exist or belongs to another channel
- 409 UPLOAD_INCOMPLETE: when parts are missing
- 410 UPLOAD_EXPIRED: when storage no longer has the upload

---

#### GET /videos/{publicId} (SI-03.12)

**Response 200:**
- public_id: string
- url: string
- title: string
- duration_seconds: number
- metadata: object — `width`, `height`, `video_codec`, `audio_codec` (nullable), `bit_rate` (nullable)
- content_type: string
- size_bytes: integer
- thumbnail_url: string — presigned address, valid for 1 hour
- channel: object — `name`, `nickname`
- created_at: string (ISO 8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not `ready`

---

#### GET /videos/{publicId}/stream (SI-03.12)

**Response 302:** redirect to the object storage.
- Location: presigned `GET`, valid for 6 hours. Storage answers `206 Partial Content` to `Range` requests
- Cache-Control: no-store

**Error responses:**
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not `ready`

---

#### GET /videos/{publicId}/download (SI-03.12)

**Response 302:** redirect to the object storage.
- Location: presigned `GET`, valid for 1 hour, answered with `Content-Disposition: attachment` and the original file name
- Cache-Control: no-store

**Error responses:**
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not `ready`

---

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ 401 | ✓ creates in the user's own channel | — |
| GET /videos/{publicId}/upload | ✗ 401 | ✗ 404 | ✓ |
| POST /videos/{publicId}/upload/part-urls | ✗ 401 | ✗ 404 | ✓ |
| POST /videos/{publicId}/upload/complete | ✗ 401 | ✗ 404 | ✓ |
| GET /videos/{publicId} | ✓ `ready` only | ✓ `ready` only | ✓ `ready` only |
| GET /videos/{publicId}/stream | ✓ `ready` only | ✓ `ready` only | ✓ `ready` only |
| GET /videos/{publicId}/download | ✓ `ready` only | ✓ `ready` only | ✓ `ready` only |

**Owner** means `JWT.sub` equals `channels.user_id` of the channel in `videos.channel_id`. Another user's video answers 404, so the response does not reveal that it exists. Video endpoints are not rate limited (per `phase-02-auth/TD-08`).

---

### Error Catalog

| errorCode | HTTP | Message | Trigger |
|-----------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown video, another channel's video on owner endpoints, or a video not `ready` on public endpoints |
| INVALID_PART_NUMBER | 400 | Part number is out of range for this upload | `part-urls` with a number above `part_count` |
| UPLOAD_ALREADY_COMPLETED | 409 | Upload has already been completed | `part-urls` on a video that is not a draft |
| UPLOAD_INCOMPLETE | 409 | Upload has missing parts | `complete` before every part is stored |
| UPLOAD_EXPIRED | 410 | Upload has expired, start a new one | The multipart upload no longer exists in storage and there is no assembled file |

`VALIDATION_ERROR` (400) is inherited from Phase 02. The 401 comes from the inherited `JwtAuthGuard` and keeps its current body, `{ "message": "Unauthorized", "statusCode": 401 }`, without a domain code. Failures of the processing are not HTTP errors: they appear as `status: error` with `failure_reason`.

---

### Events/Messages

#### Queue `video-processing` — job `process-video`

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job ID:** `videoId`, so a video has at most one retained job. A job added again after completion finds the video in a final status and does nothing.
**Producer:** `VideoProcessingQueue`, called when an upload is completed and by the reconciliation (per `phase-03-videos/TD-01`, `phase-03-videos/TD-09`)
**Consumer:** `VideoProcessor` in the `video-worker` container (per `phase-03-videos/TD-05`)
**Trigger:** the video moves from `draft` to `processing`
**Delivery semantics:** at-least-once; the consumer ignores a video that is not in `processing` (per `phase-03-videos/TD-09`)
**Retry:** 3 attempts, exponential backoff from 5 seconds. `UNSUPPORTED_MEDIA` is not retried. Completed jobs are removed; failed jobs are kept.

#### Queue `video-reconciliation` — job `reconcile-videos`

**Payload:** none
**Producer:** job scheduler registered when the worker starts, every 60 seconds (per `phase-03-videos/TD-09`)
**Consumer:** `VideoReconciliationProcessor` in the `video-worker` container
**Trigger:** time
**Delivery semantics:** at-least-once; each step is idempotent. Looks only at videos unchanged for more than 60 seconds:

| Situation | Action |
|-----------|--------|
| `draft` with `upload_completion_requested_at` | Repeats the completion |
| `processing` without a job | Enqueues the job |
| `processing` with a failed job | Moves the video to `error` with the reason of the job |
| `processing` with a waiting, delayed or active job | Nothing |

---

## Dependency Map

```
SI-03.1 (root)
├── SI-03.2 — storage service needs MinIO and its configuration
│   └── SI-03.9 — media inspection reads objects from storage
└── SI-03.3 — migration needs the configured stack
    ├── SI-03.4 — service needs the entity
    └── SI-03.5 — module needs the entity; queue needs Redis (SI-03.1)

SI-03.2 + SI-03.4
└── SI-03.6 — upload uses storage and the video service

SI-03.5 + SI-03.6
└── SI-03.7 — completion enqueues the processing
    └── SI-03.8 — endpoints expose the upload services
        └── SI-03.12 — delivery extends the same controller

SI-03.4 + SI-03.5 + SI-03.9
└── SI-03.10 — worker consumes the queue, runs the inspection and saves the status

SI-03.7 + SI-03.10
└── SI-03.11 — reconciliation repeats the completion and reads job situations

SI-03.11 + SI-03.12
└── SI-03.13 — full flow
```

Linearized order: SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12 → SI-03.13

---

## Deliverables

- [ ] SI-03.1 — Preparar Dependências, Configuração e Serviços Docker
- [ ] SI-03.2 — Criar Módulo de Storage
- [ ] SI-03.3 — Criar Entidade Video e Migration
- [ ] SI-03.4 — Criar VideosService
- [ ] SI-03.5 — Criar Fila de Processamento
- [ ] SI-03.6 — Iniciar e Acompanhar Upload
- [ ] SI-03.7 — Concluir Upload
- [ ] SI-03.8 — Expor Endpoints de Upload
- [ ] SI-03.9 — Extrair Metadados e Thumbnail
- [ ] SI-03.10 — Processar Vídeos no Worker
- [ ] SI-03.11 — Reconciliar Vídeos Parados
- [ ] SI-03.12 — Expor Consulta, Streaming e Download
- [ ] SI-03.13 — Verificar o Fluxo Completo e Documentar

**Full test suites:**

- [ ] Unit and integration tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`docker compose exec nestjs-api npm run build`)
