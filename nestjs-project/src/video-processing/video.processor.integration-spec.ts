import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { generateMedia, MP4_OUTPUT, videoInput } from '../test/media-fixtures';
import { createTestChannel, createTestVideo } from '../test/video-fixtures';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from '../videos/entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { WorkerModule } from '../worker.module';
import { VideoProcessor } from './video.processor';

describe('VideoProcessor (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let mp4: Buffer;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    storage = module.get(StorageService, { strict: false });
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });
    mp4 = await generateMedia(...videoInput(), ...MP4_OUTPUT);
  }, 30_000);

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function storeVideo(content?: Buffer): Promise<Video> {
    const channel = await createTestChannel(dataSource);
    const video = await createTestVideo(dataSource, channel.id, {
      status: VideoStatus.PROCESSING,
    });
    if (content) {
      await storage.putObject(video.storage_key, content, video.content_type);
    }
    return video;
  }

  /** Same options of the producer, except for the waiting between attempts. */
  async function enqueue({ id }: Video): Promise<void> {
    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: id },
      {
        jobId: id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 10 },
        removeOnComplete: true,
      },
    );
  }

  async function waitForResult({ id }: Video): Promise<Video> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id });
      if (video.status !== VideoStatus.PROCESSING) return video;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Video ${id} is still being processed`);
  }

  it('should make a valid video ready with metadata and thumbnail', async () => {
    const video = await storeVideo(mp4);

    await enqueue(video);
    const result = await waitForResult(video);

    expect(result).toMatchObject({
      status: VideoStatus.READY,
      failure_reason: null,
      thumbnail_key: `videos/${video.id}/thumbnail.jpg`,
      metadata: { width: 320, height: 240, video_codec: 'h264' },
    });
    expect(result.duration_seconds).toBeCloseTo(2, 0);
    await expect(
      storage.getObjectSize(result.thumbnail_key!),
    ).resolves.toBeGreaterThan(0);
  }, 20_000);

  it('should reject unsupported media after a single attempt', async () => {
    const video = await storeVideo(Buffer.from('this is not a video'));

    await enqueue(video);

    await expect(waitForResult(video)).resolves.toMatchObject({
      status: VideoStatus.ERROR,
      failure_reason: VideoFailureReason.UNSUPPORTED_MEDIA,
      thumbnail_key: null,
    });
    expect((await queue.getJob(video.id))?.attemptsMade).toBe(1);
  }, 20_000);

  it('should give up on an unreadable object after three attempts', async () => {
    const video = await storeVideo();

    await enqueue(video);

    await expect(waitForResult(video)).resolves.toMatchObject({
      status: VideoStatus.ERROR,
      failure_reason: VideoFailureReason.PROCESSING_FAILED,
    });
    expect((await queue.getJob(video.id))?.attemptsMade).toBe(3);
  }, 20_000);

  it('should try again when the database rejects the final update', async () => {
    const video = await storeVideo(mp4);
    const markReady = jest
      .spyOn(module.get(VideosService, { strict: false }), 'markReady')
      .mockRejectedValueOnce(new Error('database is down'));

    await enqueue(video);

    await expect(waitForResult(video)).resolves.toMatchObject({
      status: VideoStatus.READY,
    });
    expect(markReady).toHaveBeenCalledTimes(2);
  }, 20_000);

  it('should change nothing when a ready video is processed again', async () => {
    const video = await storeVideo(mp4);
    await enqueue(video);
    const ready = await waitForResult(video);
    const { worker } = module.get(VideoProcessor, { strict: false });
    const completed = new Promise((resolve) =>
      worker.on('completed', ({ timestamp }) => {
        if (timestamp >= secondStart) resolve(undefined);
      }),
    );
    const secondStart = Date.now();
    while (await queue.getJob(video.id)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    await enqueue(video);
    await completed;

    await expect(waitForResult(video)).resolves.toEqual(ready);
  }, 20_000);
});
