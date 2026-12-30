# phase-03-videos — Progress

**Status:** completed
**SIs:** 13/13 completed

### SI-03.1 — Preparar Dependências, Configuração e Serviços Docker
- **Status:** completed
- **Tests:** 8/8 passing (env.validation.integration-spec.ts)
- **Observations:** The official MinIO images are no longer published, so Compose uses `pgsty/minio`. The suites used to run on the development database; they now use their own database, bucket and queue prefix. `@nestjs/bullmq` stays on version 11 because version 12 is ESM-only.

### SI-03.2 — Criar Módulo de Storage
- **Status:** completed
- **Tests:** 9/9 passing (storage.service.integration-spec.ts, storage.module.spec.ts)
- **Observations:** none

### SI-03.3 — Criar Entidade Video e Migration
- **Status:** completed
- **Tests:** 7/7 passing (video.entity.integration-spec.ts, migrations.integration-spec.ts)
- **Observations:** The new foreign key made the parallel table drops in the setup of `migrations.integration-spec.ts` deadlock; they now run one at a time.

### SI-03.4 — Criar VideosService
- **Status:** completed
- **Tests:** 20/20 passing (videos.service.integration-spec.ts, videos.service.spec.ts, public-id.util.spec.ts, channels.service.integration-spec.ts)
- **Observations:** none

### SI-03.5 — Criar Fila de Processamento
- **Status:** completed
- **Tests:** 5/5 passing (video-processing.queue.integration-spec.ts, videos.module.spec.ts)
- **Observations:** BullMQ waits forever when Redis is unreachable, so the producer has its own 3-second limit.

### SI-03.6 — Iniciar e Acompanhar Upload
- **Status:** completed
- **Tests:** 10/10 passing (upload-geometry.util.spec.ts, and the `start` and `resume` groups of video-uploads.service.integration-spec.ts)
- **Observations:** none

### SI-03.7 — Concluir Upload
- **Status:** completed
- **Tests:** 11/11 passing (video-uploads.service.spec.ts, and the `complete` group of video-uploads.service.integration-spec.ts)
- **Observations:** none

### SI-03.8 — Expor Endpoints de Upload
- **Status:** completed
- **Tests:** 14/14 passing (video-uploads.e2e-spec.ts)
- **Observations:** `filename` rejects control characters, because PostgreSQL does not store the null character.

### SI-03.9 — Extrair Metadados e Thumbnail
- **Status:** completed
- **Tests:** 19/19 passing (media-tool.util.integration-spec.ts, media-inspector.service.integration-spec.ts)
- **Observations:** FFmpeg reports a format outside the allowlist as "Invalid argument", different from the code for unreadable data; both mean unsupported media. FFmpeg reads QuickTime and Matroska with the same formats of MP4 and WebM, so the inspector also checks the brand of the first and the codecs of the second.

### SI-03.10 — Processar Vídeos no Worker
- **Status:** completed
- **Tests:** 15/15 passing (video.processor.spec.ts, video.processor.integration-spec.ts, worker.module.integration-spec.ts)
- **Observations:** none

### SI-03.11 — Reconciliar Vídeos Parados
- **Status:** completed
- **Tests:** 8/8 passing (video-reconciliation.service.integration-spec.ts, video-reconciliation.processor.integration-spec.ts)
- **Observations:** Checked with the containers: Redis stopped before the completion and the API process killed right after it; the video became `ready` in about one minute without another client call.

### SI-03.12 — Expor Consulta, Streaming e Download
- **Status:** completed
- **Tests:** 4/4 passing (video-delivery.e2e-spec.ts)
- **Observations:** none

### SI-03.13 — Verificar o Fluxo Completo e Documentar
- **Status:** completed
- **Tests:** 1/1 passing (video-flow.e2e-spec.ts); full suites: `npm test` 247/247, `npm run test:e2e` 71/71
- **Observations:** Also checked outside the suites, with the `video-worker` container: a 162 MB MP4 sent in 3 parts became `ready`, streamed with 206 and downloaded with the same hash. The largest size accepted (10 GiB, 160 parts) was tested up to the signing of the parts, not with a real transfer.
