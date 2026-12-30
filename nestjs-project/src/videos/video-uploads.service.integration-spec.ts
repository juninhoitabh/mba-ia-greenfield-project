import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { InfrastructureModule } from '../infrastructure.module';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { requestSignedUrl } from '../test/storage-client';
import { createTestChannel } from '../test/video-fixtures';
import { UsersModule } from '../users/users.module';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { PART_SIZE_BYTES, VIDEO_PROCESSING_QUEUE } from './videos.constants';
import {
  InvalidPartNumberException,
  UploadAlreadyCompletedException,
  UploadExpiredException,
  UploadIncompleteException,
  VideoNotFoundException,
} from './videos.exceptions';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

describe('VideoUploadsService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let repository: Repository<Video>;
  let storage: StorageService;
  let videos: VideosService;
  let queue: Queue;
  let uploads: VideoUploadsService;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [InfrastructureModule, UsersModule, VideosModule],
    }).compile();
    dataSource = module.get(DataSource);
    repository = dataSource.getRepository(Video);
    storage = module.get(StorageService, { strict: false });
    videos = module.get(VideosService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE), {
      strict: false,
    });
    uploads = module.get(VideoUploadsService);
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const start = (size: number, filename = 'My trip.final.mp4') =>
    uploads.start(channel.user_id, {
      filename,
      content_type: 'video/mp4',
      size_bytes: size,
    });

  async function send(video: Video, partNumber: number, body: Buffer) {
    const [part] = await uploads.signParts(channel.user_id, video.public_id, [
      partNumber,
    ]);
    const response = await requestSignedUrl(part.url, { method: 'PUT', body });
    expect(response.status).toBe(200);
  }

  async function startAndSend(): Promise<Video> {
    const video = await start(100);
    await send(video, 1, randomBytes(100));
    return video;
  }

  const complete = (video: Video) =>
    uploads.complete(channel.user_id, video.public_id);
  const reload = ({ id }: Video) => repository.findOneByOrFail({ id });

  describe('start', () => {
    it('should create a draft linked to an open upload', async () => {
      const video = await start(100);

      expect(video).toMatchObject({
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
        title: 'My trip.final',
        original_filename: 'My trip.final.mp4',
        storage_key: `videos/${video.id}/original`,
      });
      await expect(
        storage.listParts(video.storage_key, video.upload_id),
      ).resolves.toEqual([]);
    });

    it('should discard the upload when the draft cannot be saved', async () => {
      const failure = new Error('database is down');
      jest.spyOn(videos, 'createDraft').mockRejectedValueOnce(failure);
      const create = jest.spyOn(storage, 'createMultipartUpload');

      await expect(start(100)).rejects.toBe(failure);

      const [key] = create.mock.calls[0];
      const uploadId = await (create.mock.results[0].value as Promise<string>);
      await expect(storage.listParts(key, uploadId)).resolves.toBeNull();
    });

    it('should keep the original error when discarding also fails', async () => {
      const failure = new Error('database is down');
      jest.spyOn(videos, 'createDraft').mockRejectedValueOnce(failure);
      jest
        .spyOn(storage, 'abortMultipartUpload')
        .mockRejectedValueOnce(new Error('storage is down'));

      await expect(start(100)).rejects.toBe(failure);
    });
  });

  describe('resume', () => {
    it('should finish an interrupted upload by sending only the missing part', async () => {
      const first = randomBytes(PART_SIZE_BYTES);
      const last = randomBytes(500);
      const video = await start(PART_SIZE_BYTES + 500);
      await send(video, 2, last);

      const interrupted = await uploads.getState(
        channel.user_id,
        video.public_id,
      );
      expect(interrupted.uploadedParts).toEqual([2]);
      await expect(complete(video)).rejects.toThrow(UploadIncompleteException);

      await send(video, 1, first);
      await expect(complete(video)).resolves.toMatchObject({
        status: VideoStatus.PROCESSING,
      });
      const stored = await requestSignedUrl(
        await storage.signPublicRead(video.storage_key, 60),
      );
      expect(stored.body.equals(Buffer.concat([first, last]))).toBe(true);
    }, 60_000);

    it('should only sign existing parts of drafts', async () => {
      const video = await startAndSend();
      const sign = (parts: number[]) =>
        uploads.signParts(channel.user_id, video.public_id, parts);

      await expect(sign([1, 2])).rejects.toThrow(InvalidPartNumberException);
      await complete(video);
      await expect(sign([1])).rejects.toThrow(UploadAlreadyCompletedException);
    });

    it('should hide the upload from other users', async () => {
      const video = await startAndSend();
      const { user_id } = await createTestChannel(dataSource);

      for (const attempt of [
        () => uploads.signParts(user_id, video.public_id, [1]),
        () => uploads.getState(user_id, video.public_id),
        () => uploads.complete(user_id, video.public_id),
      ]) {
        await expect(attempt()).rejects.toThrow(VideoNotFoundException);
      }
      expect((await reload(video)).status).toBe(VideoStatus.DRAFT);
    });
  });

  describe('complete', () => {
    it('should survive concurrent and repeated calls with one job', async () => {
      const video = await startAndSend();

      const results = await Promise.all([complete(video), complete(video)]);
      results.push(await complete(video));

      expect(results.map(({ status }) => status)).toEqual(
        Array(3).fill(VideoStatus.PROCESSING),
      );
      expect((await queue.getJobs()).map(({ id }) => id)).toEqual([video.id]);
    });

    it('should recover when the answer of the assembly was lost', async () => {
      const video = await startAndSend();
      const assemble = storage.completeMultipartUpload.bind(storage);
      jest
        .spyOn(storage, 'completeMultipartUpload')
        .mockImplementationOnce(async (...args) => {
          await assemble(...args);
          throw new Error('connection reset');
        });

      await expect(complete(video)).rejects.toThrow('connection reset');
      expect(await reload(video)).toMatchObject({
        status: VideoStatus.DRAFT,
        upload_completion_requested_at: expect.any(Date),
      });
      const { uploadedParts } = await uploads.getState(
        channel.user_id,
        video.public_id,
      );
      expect(uploadedParts).toEqual([1]);

      await expect(complete(video)).resolves.toMatchObject({
        status: VideoStatus.PROCESSING,
      });
    });

    it('should enqueue on the next call when the queue was unavailable', async () => {
      const video = await startAndSend();
      jest
        .spyOn(queue, 'add')
        .mockRejectedValueOnce(new Error('queue is down'));

      await expect(complete(video)).rejects.toThrow('queue is down');
      await complete(video);

      expect((await queue.getJobs()).map(({ id }) => id)).toEqual([video.id]);
    });

    it('should report a discarded upload as expired, every time', async () => {
      const video = await startAndSend();
      await storage.abortMultipartUpload(video.storage_key, video.upload_id);

      await expect(
        uploads.getState(channel.user_id, video.public_id),
      ).rejects.toThrow(UploadExpiredException);
      await expect(complete(video)).rejects.toThrow(UploadExpiredException);
      await expect(complete(video)).rejects.toThrow(UploadExpiredException);
      await expect(
        uploads.signParts(channel.user_id, video.public_id, [1]),
      ).rejects.toThrow(UploadExpiredException);

      expect(await reload(video)).toMatchObject({
        status: VideoStatus.ERROR,
        failure_reason: VideoFailureReason.UPLOAD_EXPIRED,
      });
      await expect(
        uploads.getState(channel.user_id, video.public_id),
      ).resolves.toMatchObject({ uploadedParts: [] });
    });
  });
});
