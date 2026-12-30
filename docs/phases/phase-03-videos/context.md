---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-30T13:02:29-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T13:23:44-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-30T13:02:29-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-30T13:02:29-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-30T13:02:29-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-30T13:02:29-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição das informações do vídeo, categorias, visibilidade público/unlisted, fluxo de publicação e painel de gerenciamento (Fase 04); página de visualização, player, contagem de visualizações e sugestões (Fase 05); transcodificação; interface de upload no `next-frontend/`.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — nenhuma tela de vídeo nesta fase; o contrato HTTP fica disponível em `nestjs-project/openapi.json` para o frontend consumir depois.

**Sequencing notes:** Depende da Fase 01 (configuração base) e da Fase 02 (autenticação, usuários e canais).

**Neighbors (for boundary detection only):** Fase 02 — Cadastro, Login e Gerenciamento de Conta (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Processing Queue Technology | decided | A (BullMQ + Redis) | @nestjs/bullmq@^11.0.5, bullmq@^5.81.6 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Cross-layer | 10GB Upload Protocol | decided | A (Presigned S3 multipart upload) | — |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Object Storage Client Library | decided | A (AWS SDK v3) | @aws-sdk/client-s3@^3.1199.0, @aws-sdk/s3-request-presigner@^3.1199.0 |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Bucket Layout and Storage Addressing | decided | A (One private bucket, internal + public endpoints) | — |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Worker Topology | decided | A (Separate container, same codebase) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Metadata and Thumbnail Extraction | decided | A (System FFmpeg via `child_process`, over HTTP) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Video URL | decided | A (Random 11-character public ID) | — |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Cross-layer | Streaming and Download Delivery | decided | A (Redirect to presigned storage URL) | — |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Status Lifecycle and Failure Policy | decided | B (State in PostgreSQL with periodic reconciliation) | — |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03, phase-03-videos/TD-04 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-05, phase-03-videos/TD-09 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-09 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-09 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-08 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis — it delivers retry, backoff, deduplication and crash recovery without custom code, has the only first-party NestJS integration, and matches the separate queue container of the target architecture. What is lost against pg-boss is transactional enqueueing, a real cost that TD-09 has to cover.

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.6`

### phase-03-videos/TD-02

**Recommendation:** presigned multipart — the only option that supports 10GB, resumes per part and keeps the API out of the data path. The cost is a client-side loop, and the server compensates by exposing which parts are already stored.

Contract parameters:

- **Geometry:** 64 MiB per part (a 10 GiB file is 160 parts, under both the 10,000-part limit and one 1,000-item `ListParts` page), maximum size 10 GiB. The declared size is stored with the draft, so the server knows the exact size of every part, including the last one, and signs only part numbers that exist.
- **Accepted types:** MP4 and WebM, the containers browsers play without transcoding. The declared type is only a claim; the worker checks the real container (TD-06).
- **Ownership:** inspecting, signing and completing an upload require the authenticated user to own the channel of the video. The storage key and upload ID always come from the database, never from the request. Knowing the public ID grants nothing: for anyone else the upload does not exist (404).
- **Two different expirations:** a part URL is valid for 1 hour and can be requested again at any time, in batches; the upload session lasts until storage discards the unfinished multipart upload. In MinIO an upload becomes eligible after 24 hours and is removed by a periodic sweep, so the API promises no exact deadline; S3 needs a lifecycle rule. After that the client starts a new upload. The same cleanup covers a multipart upload opened just before a failure to save the draft.
- **Rate limit:** signing is batched, so the 160 parts of the largest file do not need 160 API calls. The authentication limits stay as decided in `phase-02-auth/TD-08`, which leaves the other endpoints unlimited. Accepted risk: the 10 GiB limit is per video, and nothing limits how many uploads one channel keeps open. A quota is a product rule that no phase defines yet.

**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** AWS SDK v3 — it is the reference client for the production target and covers per-part presigning with typed commands, the operation at the center of TD-02.

**Libraries:** `@aws-sdk/client-s3@^3.1199.0`, `@aws-sdk/s3-request-presigner@^3.1199.0`

### phase-03-videos/TD-04

**Recommendation:** One private bucket, internal + public endpoints — private by default leaves the visibility rules of Phase 04 open, and the second endpoint is the minimum needed for a URL signed inside Docker to work outside it. A CDN or public thumbnails can be revisited with the listing pages. The browser uploads from another origin, so storage must answer CORS preflights for `PUT` and `GET`.

**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** Separate container, same codebase — provides the isolation the requirement asks for at the cost of one entrypoint, without duplicating the domain.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** System FFmpeg via `child_process`, over HTTP — cost per job stops depending on file size and no unmaintained dependency is added.

Safety requirement: a playlist renamed to `.mp4` makes FFmpeg fetch the URLs written in it, including internal ones **(verified)**. Every invocation must restrict formats and protocols (`-format_whitelist`, `-protocol_whitelist`), which blocks the attack **(verified)**, and must have a time limit and an output size limit. The input URL is built by the worker from the stored key, never taken from the job or the user, and the worker container has CPU and memory limits. A process that ends successfully without producing an image counts as a failure: seeking past the end does exactly that **(verified)**. The thumbnail comes from 10% of the duration, to avoid black opening frames, limited to 1280px wide.

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** Random 11-character public ID — the only option that is short, not enumerable and guaranteed by a constraint. It is also the only identifier used in the API contract.

**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Redirect to presigned storage URL — follows the diagram and keeps the API out of the data path in both directions. HLS can be added later without changing the stable URL.

Access policy for this phase: videos in `ready` state can be watched and downloaded without login by whoever has the URL, consistent with the project rule that anonymous users can watch freely. Phase 04 adds the publication step and visibility rules at this same point. Any other state answers 404. Validity: 6 hours for streaming, 1 hour for download. The original file is delivered as uploaded, without transcoding, so playback also depends on the browser supporting its codec; the codecs are stored with the metadata. Redirects are not cacheable, since they carry a signature.

**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** State in PostgreSQL with periodic reconciliation — it is the smallest option that covers the three windows without depending on the client. The outbox becomes worthwhile when other events need guaranteed publication.

Completion is confirmed by the object, not by the upload ID: after assembly, storage answers `NoSuchUpload` both for a finished and for a discarded upload **(verified)**. Each video owns exactly one key and one upload, so an object with the declared size under that key means the upload finished; when storage confirms that both the object and the upload are gone, the session expired and the API says so. Any other storage error (timeout, 5xx, access denied) is transient: the request stays recorded and is tried again.

Failure policy: 3 attempts with exponential backoff starting at 5 seconds. A file without a video stream or duration fails immediately, since repeating cannot fix it. After the last attempt, or when the queue gives up on a job whose worker died, the video goes to `error` with a reason code. `error` is final: the user starts a new upload. Processing is repeatable, because it always writes the same thumbnail key and the same columns; `ready`, metadata and thumbnail key are saved in one update, after the thumbnail is stored. Failed jobs stay in the queue, so that reconciliation can tell a failed job from one that was never enqueued. A job only succeeds after `ready` is committed: if the database is unavailable at that moment, the job fails and is retried.

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — Clear file boundaries per domain, typed injection via `ConfigType<typeof xxxConfig>`, natural scalability. The `registerAs()` factory is dual-purpose: DI token + plain importable function.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — `data-source.ts` imports the factory, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** `@nestjs/swagger` com o CLI plugin — preserva `class-validator` como fonte dos schemas e mantém o boilerplate baixo.

**Libraries:** `@nestjs/swagger`

### openapi-docs-nestjs/TD-02

**Recommendation:** UI em runtime e `openapi.json` exportado — todo endpoint novo exige reexportar o arquivo (`npm run openapi:export`).

**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_
- HTTP errors use `{ statusCode, error, message }`; services throw `DomainException` subclasses mapped by the global `DomainExceptionFilter`. _(from phase 02)_
- Global `ValidationPipe` with `whitelist`, `forbidNonWhitelisted` and `transform`; validation errors answer `VALIDATION_ERROR`. _(from phase 02)_
- Every endpoint requires a valid access token by default (`JwtAuthGuard` as `APP_GUARD`); `@Public()` opts out. _(from phase 02)_
- `ThrottlerGuard` is registered globally with the authentication limits; other controllers opt out with `@SkipThrottle()`. _(from phase 02)_
- Entities use snake_case properties, uuid primary keys and declare both sides of every relation. _(from phase 02)_
- Schema changes ship as migrations generated by the TypeORM CLI, verified in both directions by `migrations.integration-spec.ts`. _(from phase 02)_
- Each entity belongs to one module, which owns its writes; other modules use the exported service. _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | Tratadas na fatia `phase-02-auth-frontend`; sem efeito sobre esta fase. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

_(from `.claude/skills/testing-guide-nestjs-project/SKILL.md`)_

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity | Integration: constraints, defaults |
| Service with branching + DB | Unit: branch logic + Integration: DB contract |
| Service with DB only | Integration: DB contract |
| Service with side-effect dependency (storage, queue) | Integration against the real service |
| Module with configured imports | Unit: compilation |
| Controller | E2E only |
| DTO | E2E: one validation wiring test per endpoint |

Integration and E2E suites share one database and run with `--runInBand`. In this phase they also use the real MinIO, Redis and FFmpeg of the Compose stack; storage and queue are never simulated in these layers.
