import { randomBytes, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import { InfrastructureModule } from '../infrastructure.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { requestSignedUrl } from '../test/storage-client';
import { createTestChannel, createTestVideo } from '../test/video-fixtures';
import { UsersModule } from '../users/users.module';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { VideosModule } from '../videos/videos.module';
import { VideoReconciliationService } from './video-reconciliation.service';

// VideosModule only produces jobs, so the situation of each one stays as set.
describe('VideoReconciliationService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let service: VideoReconciliationService;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [InfrastructureModule, UsersModule, VideosModule],
      providers: [VideoReconciliationService],
    }).compile();
    dataSource = module.get(DataSource);
    storage = module.get(StorageService, { strict: false });
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });
    service = module.get(VideoReconciliationService);
  }, 30_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    channel = await createTestChannel(dataSource);
  });

  async function createStopped(overrides: Partial<Video>): Promise<Video> {
    const video = await createTestVideo(dataSource, channel.id, overrides);
    await dataSource.query(
      `UPDATE videos SET updated_at = now() - interval '2 minutes' WHERE id = $1`,
      [video.id],
    );
    return video;
  }

  /** The client asked to complete, and the flow stopped before or after the assembly. */
  async function createInterrupted(assembled: boolean): Promise<Video> {
    const id = randomUUID();
    const storage_key = `videos/${id}/original`;
    const upload_id = await storage.createMultipartUpload(
      storage_key,
      'video/mp4',
    );
    const url = await storage.signPartUpload(
      storage_key,
      upload_id,
      { partNumber: 1, size: 100 },
      60,
    );
    await requestSignedUrl(url, { method: 'PUT', body: randomBytes(100) });
    if (assembled) {
      const parts = await storage.listParts(storage_key, upload_id);
      await storage.completeMultipartUpload(storage_key, upload_id, parts!);
    }
    return createStopped({
      id,
      storage_key,
      upload_id,
      size_bytes: 100,
      upload_completion_requested_at: new Date(),
    });
  }

  const reload = ({ id }: Video) =>
    dataSource.getRepository(Video).findOneByOrFail({ id });
  const pendingJobs = async () =>
    (await queue.getJobs(['waiting'])).map(({ id }) => id);

  it.each([true, false])(
    'should finish a requested completion (file assembled: %s)',
    async (assembled) => {
      const video = await createInterrupted(assembled);

      await service.reconcile();

      expect((await reload(video)).status).toBe(VideoStatus.PROCESSING);
      expect(await pendingJobs()).toEqual([video.id]);
    },
  );

  it('should expire a requested completion whose upload was discarded', async () => {
    const video = await createInterrupted(false);
    await storage.abortMultipartUpload(video.storage_key, video.upload_id);

    await service.reconcile();

    expect(await reload(video)).toMatchObject({
      status: VideoStatus.ERROR,
      failure_reason: VideoFailureReason.UPLOAD_EXPIRED,
    });
  });

  it('should enqueue once a processing video without a job', async () => {
    const video = await createStopped({ status: VideoStatus.PROCESSING });

    await service.reconcile();
    await service.reconcile();

    expect(await pendingJobs()).toEqual([video.id]);
    expect((await reload(video)).status).toBe(VideoStatus.PROCESSING);
  });

  it('should record the failure of the job that was not recorded', async () => {
    const video = await createStopped({ status: VideoStatus.PROCESSING });
    await service.reconcile();
    const { host, port, prefix } = queueConfig();
    const worker = new Worker(
      VIDEO_PROCESSING_QUEUE,
      () =>
        Promise.reject(
          new UnrecoverableError(VideoFailureReason.UNSUPPORTED_MEDIA),
        ),
      { connection: { host, port }, prefix },
    );
    await new Promise((resolve) => worker.once('failed', resolve));
    await worker.close();

    await service.reconcile();

    expect(await reload(video)).toMatchObject({
      status: VideoStatus.ERROR,
      failure_reason: VideoFailureReason.UNSUPPORTED_MEDIA,
    });
  });

  it('should leave recent videos and unfinished drafts alone', async () => {
    const recent = await createTestVideo(dataSource, channel.id, {
      status: VideoStatus.PROCESSING,
    });
    const unfinished = await createStopped({});

    await service.reconcile();

    expect(await pendingJobs()).toEqual([]);
    expect((await reload(recent)).status).toBe(VideoStatus.PROCESSING);
    expect((await reload(unfinished)).status).toBe(VideoStatus.DRAFT);
  });

  it('should reconcile the others when one video fails', async () => {
    // The stored part does not match the declared size, so completing fails.
    const broken = await createInterrupted(false);
    await dataSource
      .getRepository(Video)
      .update({ id: broken.id }, { size_bytes: 999 });
    await dataSource.query(
      `UPDATE videos SET updated_at = now() - interval '3 minutes' WHERE id = $1`,
      [broken.id],
    );
    const healthy = await createStopped({ status: VideoStatus.PROCESSING });

    await service.reconcile();

    expect((await reload(broken)).status).toBe(VideoStatus.DRAFT);
    expect(await pendingJobs()).toEqual([healthy.id]);
  });
});
