---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-30T13:22:45-03:00"
  bullmq:
    version: "^5.81.6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-30T13:22:45-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1199.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-30T13:22:45-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1199.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-30T13:22:45-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-30T13:23:44-03:00"
---

# phase-03-videos — Library References

Excerpts pulled via Context7 for the libraries decided in this phase, limited to the surface the plan uses. Points marked **(verified)** were executed against the real service on 2026-12-30.

### @nestjs/bullmq

**Decided in:** `phase-03-videos/TD-01`. **Stay on 11.x:** version 12 is ESM-only; this project compiles and tests as CommonJS.

```typescript
BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (config: ConfigType<typeof queueConfig>) => ({ connection: { host, port } }),
});
BullModule.registerQueue({ name: 'video-processing' }); // producer: @InjectQueue('video-processing')

@Processor('video-processing')
export class VideoProcessor extends WorkerHost {
  async process(job: Job): Promise<void> {}

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {}
}
```

- Any application that registers a `@Processor` provider starts consuming. Keep processors out of the modules imported by the API.
- An error thrown by `process` fails the attempt; returning normally completes the job.

### bullmq

**Decided in:** `phase-03-videos/TD-01`, used by `phase-03-videos/TD-09`.

- **Retries:** `queue.add(name, data, { jobId, attempts: 3, backoff: { type: 'exponential', delay: 5000 } })`.
- **No retry:** throwing `UnrecoverableError` moves the job to `failed` regardless of `attempts`.
- **Deduplication:** adding a job whose `jobId` still exists in any state, `completed` and `failed` included, is ignored. A custom `jobId` cannot contain `:`; a UUID is valid.
- **Delivery:** at least once. A worker that dies loses the lock (`lockDuration`, 30s by default); the job is stalled and picked up again up to `maxStalledCount` times (default 1), then fails with "job stalled more than allowable limit".
- **State:** `job.getState()` returns `waiting`, `active`, `delayed`, `completed`, `failed` and others.
- **Schedules:** `queue.upsertJobScheduler(schedulerId, { every: ms }, { name })` creates or updates one repeating job; calling it on every start does not create duplicates.

### @aws-sdk/client-s3

**Decided in:** `phase-03-videos/TD-03`.

- Client for MinIO: `new S3Client({ endpoint, region, credentials, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED' })`. Without the last option, presigned uploads carry a checksum computed for an empty body.
- Multipart: `CreateMultipartUploadCommand` → `UploadPartCommand` (by the client, presigned) → `ListPartsCommand` (up to 1,000 parts per page, returns `PartNumber`, `ETag`, `Size`) → `CompleteMultipartUploadCommand` with `{ PartNumber, ETag }` in ascending order. `AbortMultipartUploadCommand` discards the parts.
- After completion, `ListParts`, `CompleteMultipartUpload` and a late part `PUT` answer `NoSuchUpload`, while `HeadObjectCommand` returns the assembled size **(verified)**.

### @aws-sdk/s3-request-presigner

**Decided in:** `phase-03-videos/TD-03`, used by `phase-03-videos/TD-02` and `phase-03-videos/TD-08`.

```typescript
await getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber, ContentLength }), {
  expiresIn: 3600,
  signableHeaders: new Set(['host', 'content-length']),
});
```

- With `content-length` signed, a part of any other size is rejected with 403 `SignatureDoesNotMatch` **(verified)**.
- The host is part of the signature: URLs for clients are signed by a client configured with `S3_PUBLIC_ENDPOINT`. Signing makes no network call.
- `GetObjectCommand` accepts `ResponseContentDisposition` and `ResponseContentType`, which become part of the signed URL.

## Runtime services and binaries

Not npm libraries; recorded here because the plan pins them.

| Component | Pinned as | Notes |
|-----------|-----------|-------|
| MinIO | `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` | amd64 and arm64. The image ships `mc` and `curl` **(verified)**, used for the bucket setup and the healthcheck. Answers CORS preflights for any origin by default. |
| Redis | `redis:7.4-alpine` | amd64 and arm64. Append-only persistence, so queued jobs survive a restart; `maxmemory-policy` stays `noeviction`, required by BullMQ. |
| FFmpeg | Debian 12 package (5.1.x) in the project's Node image | `ffprobe` and `ffmpeg` read presigned URLs with HTTP ranges; `-format_whitelist` and `-protocol_whitelist` block disguised playlists **(verified)**. |
