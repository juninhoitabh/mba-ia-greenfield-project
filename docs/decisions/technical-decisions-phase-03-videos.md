---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-30
scope_description: "Backend for large video upload and processing: job queue, 10GB upload protocol, S3-compatible storage usage, worker topology, FFmpeg extraction, unique URL, streaming/download delivery, status lifecycle and failure policy."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module, the object storage and queue integrations, the video worker process and the new Docker Compose services.
- `next-frontend/` — no open decision here: the video UI is out of scope for this phase. Cross-layer TDs below fix the HTTP contract a future client will consume; FE↔BE contract sync is already decided in `openapi-docs-nestjs/TD-02` (exported `openapi.json`).

_Given, not decided here:_ object storage is S3-compatible, with MinIO running locally in Docker (`docs/diagrams/software-arch.mermaid`). TD-03 and TD-04 decide only **how** it is used.

_Evidence:_ statements marked **(verified)** were executed on 2026-12-30 against a real MinIO container and FFmpeg 5.1.9 (Debian 12, the base of the project's Node image) before this document was written.

---

## TD-01: Processing Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the message queue as "TBD". Jobs are few, long (minutes of FFmpeg/network time) and must survive a worker crash. The queue must run as a real service in Compose and integrate with NestJS 11. The backend is compiled and tested as CommonJS (`ts-jest`), which rules out versions distributed only as ES modules.

**Options:**

### Option A: BullMQ + Redis
- Redis-backed job queue with an official NestJS integration (`@nestjs/bullmq`). Workers hold a renewable lock per job; a job whose lock expires is detected as stalled and re-queued.
- **Pros:** Retries, exponential backoff, deduplication by custom `jobId` and stalled-job recovery are built in. First-party NestJS module (`WorkerHost`, `@Processor`). `@nestjs/bullmq` 11 + `bullmq` 5 are CommonJS and match NestJS 11.
- **Cons:** Adds Redis to the stack. Enqueueing is not atomic with the PostgreSQL write (addressed in TD-09). The current major `@nestjs/bullmq` 12 is ESM-only, so the project must stay on 11 until it migrates its module system.

### Option B: RabbitMQ
- AMQP broker with acknowledgements and dead-letter exchanges, consumed through `@nestjs/microservices` or `@golevelup/nestjs-rabbitmq`.
- **Pros:** Mature broker, language-agnostic consumers, native routing and dead-lettering.
- **Cons:** Delayed retry with backoff has to be assembled from TTL + dead-letter queues. No per-job state to inspect or deduplicate. The broker's delivery acknowledgement timeout must be tuned for long jobs. Routing flexibility is unused with a single consumer type.

### Option C: pg-boss (PostgreSQL as the queue)
- Job queue stored in the PostgreSQL already in the stack, using `SKIP LOCKED`.
- **Pros:** No new infrastructure. A job can be created in the same transaction as the domain write, which removes the dual-write problem. Heartbeats detect dead workers.
- **Cons:** Current releases are ESM-only, incompatible with the project's CommonJS/`ts-jest` setup without extra tooling. No official NestJS module. Polling and job churn share the database that serves the API. Diverges from the target architecture, which draws the queue as its own container.

**Recommendation:** **Option A (BullMQ + Redis)** — it delivers retry, backoff, deduplication and crash recovery without custom code, has the only first-party NestJS integration, and matches the separate queue container of the target architecture. What is lost against pg-boss is transactional enqueueing, a real cost that TD-09 has to cover.

**Decision:** A (BullMQ + Redis)

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.6`

---

## TD-02: 10GB Upload Protocol

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** Files reach 10GB. `docs/project-plan.md` § 4 also requires resuming after a connection failure. The API must not carry the bytes. The backend defines the handshake and the client executes it, so the choice binds both sides.

**Options:**

### Option A: Presigned S3 multipart upload (direct to storage)
- `POST /videos` creates the draft and opens a multipart upload. The client asks for presigned URLs per part, `PUT`s each part straight to storage and then calls a completion endpoint. The server reads the uploaded parts with `ListParts`, so the client never reports ETags or sizes.
- **Pros:** The API handles only small JSON requests. Parts are retried and parallelized individually; resuming means asking which parts are missing. S3 standard, works the same on MinIO and AWS. The size of every part can be enforced by signing `content-length`: a different size is rejected with 403 **(verified)**.
- **Cons:** The client implements the part loop. Abandoned uploads leave parts in storage until they are expired. The browser needs a storage address it can reach (TD-04).

### Option B: Single presigned PUT
- One presigned URL, one request with the whole file.
- **Pros:** Simplest client and server.
- **Cons:** S3 limits a single `PUT` to 5GB, below the requirement. A dropped connection restarts the transfer from zero.

### Option C: tus protocol
- Resumable upload protocol with a dedicated server (`tusd` or `@tus/server`) writing to S3.
- **Pros:** Resumption is standardized, with ready-made clients.
- **Cons:** All bytes cross an application server that must be scaled for bandwidth. Adds a service and a protocol to reach something S3 multipart already offers.

### Option D: Streaming through the API
- The API receives the request body and pipes it to storage.
- **Pros:** Storage stays fully private; one endpoint.
- **Cons:** Every upload holds an API connection and its bandwidth for the entire transfer. This is the coupling the requirement forbids.

**Recommendation:** **Option A (presigned multipart)** — the only option that supports 10GB, resumes per part and keeps the API out of the data path. The cost is a client-side loop, and the server compensates by exposing which parts are already stored.

Contract parameters:

- **Geometry:** 64 MiB per part (a 10 GiB file is 160 parts, under both the 10,000-part limit and one 1,000-item `ListParts` page), maximum size 10 GiB. The declared size is stored with the draft, so the server knows the exact size of every part, including the last one, and signs only part numbers that exist.
- **Accepted types:** MP4 and WebM, the containers browsers play without transcoding. The declared type is only a claim; the worker checks the real container (TD-06).
- **Ownership:** inspecting, signing and completing an upload require the authenticated user to own the channel of the video. The storage key and upload ID always come from the database, never from the request. Knowing the public ID grants nothing: for anyone else the upload does not exist (404).
- **Two different expirations:** a part URL is valid for 1 hour and can be requested again at any time, in batches; the upload session lasts until storage discards the unfinished multipart upload. In MinIO an upload becomes eligible after 24 hours and is removed by a periodic sweep, so the API promises no exact deadline; S3 needs a lifecycle rule. After that the client starts a new upload. The same cleanup covers a multipart upload opened just before a failure to save the draft.
- **Rate limit:** signing is batched, so the 160 parts of the largest file do not need 160 API calls. The authentication limits stay as decided in `phase-02-auth/TD-08`, which leaves the other endpoints unlimited. Accepted risk: the 10 GiB limit is per video, and nothing limits how many uploads one channel keeps open. A quota is a product rule that no phase defines yet.

**Decision:** A (Presigned S3 multipart upload)

**Libraries:** —

---

## TD-03: Object Storage Client Library

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API signs URLs and controls multipart uploads; the worker writes thumbnails. The project plans to run MinIO locally and S3 in production without code changes.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Official modular SDK, pointed at MinIO through `endpoint` and `forcePathStyle`.
- **Pros:** Every multipart command can be issued and presigned individually, including signed `content-length`. Production S3 needs only configuration. Actively maintained.
- **Cons:** Larger dependency tree. By default it adds a checksum to presigned uploads that is computed for an empty body, so `requestChecksumCalculation: 'WHEN_REQUIRED'` is mandatory.

### Option B: `minio` JavaScript client
- MinIO's own S3 client.
- **Pros:** Small and with a simple API.
- **Cons:** Per-part presigning goes through a generic presign call without a typed command. Upstream MinIO was archived in 2026, which makes the client's future uncertain. Production targets S3, not MinIO.

**Recommendation:** **Option A (AWS SDK v3)** — it is the reference client for the production target and covers per-part presigning with typed commands, the operation at the center of TD-02.

**Decision:** A (AWS SDK v3)

**Libraries:** `@aws-sdk/client-s3@^3.1199.0`, `@aws-sdk/s3-request-presigner@^3.1199.0`

---

## TD-04: Bucket Layout and Storage Addressing

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Keys are persisted in the database and used by API, worker and tests. Presigned URLs embed the host in the signature: containers reach storage as `minio`, a browser on the host machine does not resolve that name. The official `minio/minio` images are no longer available on Docker Hub or Quay **(verified)**, so the local image also has to be chosen.

**Options:**

### Option A: One private bucket, per-video prefix, separate internal and public endpoints
- Keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. `S3_ENDPOINT` (Compose service name) is used for server-side calls; `S3_PUBLIC_ENDPOINT` only to sign URLs handed to clients. Local image: `pgsty/minio`, a maintained community build with versioned multi-arch tags.
- **Pros:** Everything about one video lives under one prefix. No object is public; access always goes through a short-lived signature. No collision, since the key derives from the primary key and never from the client's file name. Containers keep using the service name, as `CLAUDE.md` requires.
- **Cons:** Two endpoints to configure. Thumbnails need a signed URL as well.

### Option B: Separate buckets for videos and thumbnails, thumbnails public
- Private bucket for originals; public-read bucket for thumbnails.
- **Pros:** Thumbnails get stable, cacheable URLs.
- **Cons:** Exposes thumbnails of videos that Phase 04 will let owners keep unlisted. Two buckets and two policies before any listing page exists to benefit from it.

### Option C: One endpoint for everything
- Use a single address, adding `minio` to the host machine's `/etc/hosts`.
- **Pros:** One variable.
- **Cons:** Requires a manual change on every developer machine and breaks in production whenever internal and public addresses differ.

**Recommendation:** **Option A** — private by default leaves the visibility rules of Phase 04 open, and the second endpoint is the minimum needed for a URL signed inside Docker to work outside it. A CDN or public thumbnails can be revisited with the listing pages. The browser uploads from another origin, so storage must answer CORS preflights for `PUT` and `GET`.

**Decision:** A (One private bucket, internal + public endpoints)

**Libraries:** —

---

## TD-05: Worker Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** FFmpeg consumes CPU and must not compete with HTTP requests. The worker updates the same `videos` table the API reads and needs the same configuration, entities and storage client.

**Options:**

### Option A: Separate container, same codebase, own entrypoint
- A `video-worker` Compose service runs `src/worker.ts`, which creates a NestJS application context without an HTTP server and registers the queue processor. The API registers only the producer.
- **Pros:** Process, CPU and failure isolation; the worker scales independently. Reuses entities, configuration and services without publishing packages. Matches the "Video Worker" container of the diagram.
- **Cons:** API and worker are versioned together. FFmpeg is present in the shared development image.

### Option B: Processor inside the API process
- `@Processor` registered in the API application.
- **Pros:** No additional process.
- **Cons:** Processing competes with requests for CPU and memory, and restarting the API interrupts jobs. Contradicts the target architecture.

### Option C: Separate project or language
- A dedicated `video-worker/` package with its own dependencies.
- **Pros:** Smallest possible worker image; independent releases.
- **Cons:** Duplicates the entity, configuration and storage code, or forces shared packages into a repository that has none.

**Recommendation:** **Option A** — provides the isolation the requirement asks for at the cost of one entrypoint, without duplicating the domain.

**Decision:** A (Separate container, same codebase)

**Libraries:** —

---

## TD-06: Metadata and Thumbnail Extraction

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must read duration, dimensions and codecs and capture one frame, from files of up to 10GB uploaded by untrusted users.

**Options:**

### Option A: System FFmpeg via `child_process`, reading from storage over HTTP
- `ffprobe` (JSON output) and `ffmpeg` receive a presigned internal URL and use HTTP range requests to read only what they need. The JPEG is written to stdout and uploaded from memory.
- **Pros:** No 10GB download and no temporary disk: only headers and the area around the chosen frame are read **(verified)**. No wrapper dependency. Arguments are passed as an array, without a shell.
- **Cons:** Command arguments and output parsing are maintained by the project. Depends on storage supporting range requests, which S3 and MinIO do.

### Option B: System FFmpeg, downloading the file first
- The worker copies the object to local disk and processes it there.
- **Pros:** Independent of network behaviour during processing.
- **Cons:** Each job transfers up to 10GB and needs the same amount of disk to read a few megabytes.

### Option C: `fluent-ffmpeg` wrapper
- Fluent API over the same binaries.
- **Pros:** Less argument handling.
- **Cons:** The package is deprecated on npm ("no longer supported").

**Recommendation:** **Option A** — cost per job stops depending on file size and no unmaintained dependency is added.

Safety requirement: a playlist renamed to `.mp4` makes FFmpeg fetch the URLs written in it, including internal ones **(verified)**. Every invocation must restrict formats and protocols (`-format_whitelist`, `-protocol_whitelist`), which blocks the attack **(verified)**, and must have a time limit and an output size limit. The input URL is built by the worker from the stored key, never taken from the job or the user, and the worker container has CPU and memory limits. A process that ends successfully without producing an image counts as a failure: seeking past the end does exactly that **(verified)**. The thumbnail comes from 10% of the duration, to avoid black opening frames, limited to 1280px wide.

**Decision:** A (System FFmpeg via `child_process`, over HTTP)

**Libraries:** —

---

## TD-07: Unique Video URL

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** `docs/project-plan.md` § 4 asks for a short, unique URL that never conflicts. In Phase 04 the same URL will give access to unlisted videos, so it must not be guessable.

**Options:**

### Option A: Random 11-character public ID with a unique constraint
- 8 bytes from `crypto.randomBytes`, base64url-encoded, stored in a unique column. An insert that violates that specific constraint is retried as a new statement with a new value.
- **Pros:** Short and not enumerable (64 bits). Uniqueness is guaranteed by the database, not by probability. No dependency (current `nanoid` is ESM-only).
- **Cons:** One more column besides the primary key.

### Option B: Expose the UUID primary key
- `/videos/{uuid}`.
- **Pros:** Nothing to generate.
- **Cons:** 36 characters, not a short URL. Ties the public address to the internal key.

### Option C: Encoded sequence or title slug
- `sqids` over a counter, or a slug derived from the title.
- **Pros:** Short, or readable.
- **Cons:** Sequences can be enumerated, which would expose unlisted videos. Title slugs collide and change when the title is edited in Phase 04.

**Recommendation:** **Option A** — the only option that is short, not enumerable and guaranteed by a constraint. It is also the only identifier used in the API contract.

**Decision:** A (Random 11-character public ID)

**Libraries:** —

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback needs HTTP range requests (`206 Partial Content`). The architecture diagram shows the frontend streaming from Object Storage. Visibility rules (public/unlisted) belong to Phase 04, and the anonymous viewing page to Phase 05.

**Options:**

### Option A: API authorizes and redirects to a presigned storage URL
- `GET /videos/{publicId}/stream` and `/download` check that the video is ready and answer `302` with a presigned `GET`. Storage serves the ranges. Download adds `Content-Disposition: attachment` to the signature.
- **Pros:** Video bytes never cross the API. Range support comes from storage. The address the client keeps is stable, and each access goes through the API, where Phase 04 can add visibility rules.
- **Cons:** The signed URL can be shared until it expires. A seek after the validity needs a new request to the stable URL.

### Option B: API proxies ranges
- The API reads the `Range` header, fetches the interval and answers `206` itself.
- **Pros:** Storage is never exposed; access can be revoked at any moment.
- **Cons:** All playback traffic crosses the API, reintroducing on the way out the bottleneck TD-02 removes on the way in.

### Option C: HLS/DASH segments
- The worker transcodes into segments and a playlist.
- **Pros:** Adaptive bitrate; best playback experience.
- **Cons:** Full transcoding multiplies processing time and storage, and the phase does not ask for it.

**Recommendation:** **Option A** — follows the diagram and keeps the API out of the data path in both directions. HLS can be added later without changing the stable URL.

Access policy for this phase: videos in `ready` state can be watched and downloaded without login by whoever has the URL, consistent with the project rule that anonymous users can watch freely. Phase 04 adds the publication step and visibility rules at this same point. Any other state answers 404. Validity: 6 hours for streaming, 1 hour for download. The original file is delivered as uploaded, without transcoding, so playback also depends on the browser supporting its codec; the codecs are stored with the metadata. Redirects are not cacheable, since they carry a signature.

**Decision:** A (Redirect to presigned storage URL)

**Libraries:** —

---

## TD-09: Status Lifecycle and Failure Policy

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Serviço de processamento em segundo plano (filas)"

**Context:** The status must be correct even when something fails between storage, database and queue, three systems that share no transaction. Three windows matter: storage assembled the file but the API stopped before saving it; `processing` was saved but the job was never enqueued (API stopped, Redis down); the job ended but the final status was not saved (database down, worker killed). After the client asks for completion, recovery must not depend on it calling again. Depends on TD-01.

**Options:**

### Option A: State in PostgreSQL, idempotent steps and client retry
- States: `draft → processing → ready | error`. Transitions are conditional updates (`WHERE status = ...`), so concurrent calls cannot apply one twice. Completion assembles the object, saves `processing` and enqueues with `jobId = video id`. Every step tolerates repetition: calling completion again on a `processing` video enqueues again, and the queue discards the duplicate.
- **Pros:** No additional table or process. The client's natural retry after an error repairs any partial failure. The database is the only source of status.
- **Cons:** If the API stops at that exact point and the client never retries, the video stays in `processing`.

### Option B: Option A plus periodic reconciliation in the worker
- The completion request is recorded on the video before touching storage. A scheduled job in the worker looks for videos that stopped moving and repeats the same idempotent step: finishes a requested completion, enqueues a missing job, or records the failure of a job that already ended.
- **Pros:** Closes the three windows without the client. Uses the video row itself as the durable intent, with no extra table. Reuses the completion code instead of a second path.
- **Cons:** One periodic query. Recovery takes up to one interval instead of being immediate.

### Option C: Transactional outbox
- The transition and an outbox row are saved in one transaction; a relay publishes to the queue.
- **Pros:** Publication is guaranteed without the client.
- **Cons:** Adds a table and a relay with its own polling and cleanup, and still covers only the enqueueing window: storage assembly and a lost final status need reconciliation anyway.

### Option D: Queue as the source of status
- The API reads the state from BullMQ.
- **Pros:** No synchronization between queue and database.
- **Cons:** Finished jobs are removed, status is lost if Redis is cleared, and the requirement asks for the status in the database.

**Recommendation:** **Option B** — it is the smallest option that covers the three windows without depending on the client. The outbox becomes worthwhile when other events need guaranteed publication.

Completion is confirmed by the object, not by the upload ID: after assembly, storage answers `NoSuchUpload` both for a finished and for a discarded upload **(verified)**. Each video owns exactly one key and one upload, so an object with the declared size under that key means the upload finished; when storage confirms that both the object and the upload are gone, the session expired and the API says so. Any other storage error (timeout, 5xx, access denied) is transient: the request stays recorded and is tried again.

Failure policy: 3 attempts with exponential backoff starting at 5 seconds. A file without a video stream or duration fails immediately, since repeating cannot fix it. After the last attempt, or when the queue gives up on a job whose worker died, the video goes to `error` with a reason code. `error` is final: the user starts a new upload. Processing is repeatable, because it always writes the same thumbnail key and the same columns; `ready`, metadata and thumbnail key are saved in one update, after the thumbnail is stored. Failed jobs stay in the queue, so that reconciliation can tell a failed job from one that was never enqueued. A job only succeeds after `ready` is committed: if the database is unavailable at that moment, the job fails and is retried.

**Decision:** B (State in PostgreSQL with periodic reconciliation)

**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Processing Queue Technology | BullMQ + Redis | A (BullMQ + Redis) |
| TD-02 | Cross-layer | 10GB Upload Protocol | Presigned S3 multipart upload | A (Presigned S3 multipart upload) |
| TD-03 | Backend | Object Storage Client Library | AWS SDK v3 | A (AWS SDK v3) |
| TD-04 | Backend | Bucket Layout and Storage Addressing | One private bucket, internal + public endpoints | A (One private bucket, internal + public endpoints) |
| TD-05 | Backend | Worker Topology | Separate container, same codebase | A (Separate container, same codebase) |
| TD-06 | Backend | Metadata and Thumbnail Extraction | System FFmpeg over HTTP range | A (System FFmpeg via `child_process`, over HTTP) |
| TD-07 | Cross-layer | Unique Video URL | Random 11-character public ID | A (Random 11-character public ID) |
| TD-08 | Cross-layer | Streaming and Download Delivery | Redirect to presigned storage URL | A (Redirect to presigned storage URL) |
| TD-09 | Backend | Status Lifecycle and Failure Policy | State in PostgreSQL with periodic reconciliation | B (State in PostgreSQL with periodic reconciliation) |
