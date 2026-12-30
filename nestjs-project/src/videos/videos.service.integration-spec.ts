import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { createTestChannel, createTestVideo } from '../test/video-fixtures';
import { User } from '../users/entities/user.entity';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from './entities/video.entity';
import { VideoNotFoundException } from './videos.exceptions';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

const RESULT = {
  duration_seconds: 12.5,
  metadata: {
    width: 1920,
    height: 1080,
    video_codec: 'h264',
    audio_codec: 'aac',
    bit_rate: 1000,
  },
  thumbnail_key: 'videos/x/thumbnail.jpg',
};

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let repository: Repository<Video>;
  let service: VideosService;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    repository = dataSource.getRepository(Video);
    service = new VideosService(repository);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createTestChannel(dataSource);
  });

  const reload = (id: string) => repository.findOneByOrFail({ id });

  it('should create a draft with a public ID', async () => {
    const id = randomUUID();

    const video = await service.createDraft({
      id,
      channel_id: channel.id,
      title: 'Trip',
      original_filename: 'Trip.mp4',
      content_type: 'video/mp4',
      size_bytes: 5,
      storage_key: `videos/${id}/original`,
      upload_id: 'upload',
    });

    expect(video).toMatchObject({ id, status: VideoStatus.DRAFT });
    expect(video.public_id).toHaveLength(11);
  });

  describe('queries', () => {
    it('should find the video of its owner', async () => {
      const { id, public_id } = await createTestVideo(dataSource, channel.id);

      const video = await service.findOwned(public_id, channel.user_id);

      expect(video.id).toBe(id);
    });

    it('should not distinguish the video of another channel from an unknown one', async () => {
      const { public_id } = await createTestVideo(dataSource, channel.id);
      const other = await createTestChannel(dataSource);

      await expect(service.findOwned(public_id, other.user_id)).rejects.toThrow(
        VideoNotFoundException,
      );
      await expect(
        service.findOwned('unknown-id_', channel.user_id),
      ).rejects.toThrow(VideoNotFoundException);
    });

    it('should only find ready videos for the public', async () => {
      const ready = await createTestVideo(dataSource, channel.id, {
        status: VideoStatus.READY,
      });
      await expect(service.findReady(ready.public_id)).resolves.toMatchObject({
        id: ready.id,
        channel: { nickname: channel.nickname },
      });

      for (const status of [
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        VideoStatus.ERROR,
      ]) {
        const { public_id } = await createTestVideo(dataSource, channel.id, {
          status,
        });
        await expect(service.findReady(public_id)).rejects.toThrow(
          VideoNotFoundException,
        );
      }
    });

    it('should find only videos that stopped moving', async () => {
      const old = async (overrides: Partial<Video>) => {
        const video = await createTestVideo(dataSource, channel.id, overrides);
        await dataSource.query(
          `UPDATE videos SET updated_at = now() - interval '2 minutes' WHERE id = $1`,
          [video.id],
        );
        return video.id;
      };
      const processing = await old({ status: VideoStatus.PROCESSING });
      const requested = await old({
        upload_completion_requested_at: new Date(),
      });
      await old({});
      await old({ status: VideoStatus.READY });
      await old({ status: VideoStatus.ERROR });
      await createTestVideo(dataSource, channel.id, {
        status: VideoStatus.PROCESSING,
      });

      const stalled = await service.findStalled(60);

      expect(stalled.map(({ id }) => id)).toEqual([processing, requested]);
    });
  });

  describe('transitions', () => {
    it('should apply only one of two concurrent transitions', async () => {
      const { id } = await createTestVideo(dataSource, channel.id);

      const applied = await Promise.all([
        service.markProcessing(id),
        service.markProcessing(id),
      ]);

      expect(applied.sort()).toEqual([false, true]);
      expect((await reload(id)).status).toBe(VideoStatus.PROCESSING);
    });

    it('should save the whole result together with ready', async () => {
      const { id } = await createTestVideo(dataSource, channel.id, {
        status: VideoStatus.PROCESSING,
      });

      await expect(service.markReady(id, RESULT)).resolves.toBe(true);

      expect(await reload(id)).toMatchObject({
        status: VideoStatus.READY,
        ...RESULT,
      });
    });

    it('should record the reason of a failure', async () => {
      const draft = await createTestVideo(dataSource, channel.id);
      const processing = await createTestVideo(dataSource, channel.id, {
        status: VideoStatus.PROCESSING,
      });

      await service.markUploadExpired(draft.id);
      await service.markProcessingFailed(
        processing.id,
        VideoFailureReason.UNSUPPORTED_MEDIA,
      );

      expect(await reload(draft.id)).toMatchObject({
        status: VideoStatus.ERROR,
        failure_reason: VideoFailureReason.UPLOAD_EXPIRED,
      });
      expect(await reload(processing.id)).toMatchObject({
        status: VideoStatus.ERROR,
        failure_reason: VideoFailureReason.UNSUPPORTED_MEDIA,
      });
    });

    it.each([VideoStatus.READY, VideoStatus.ERROR])(
      'should never leave the final status %s',
      async (status) => {
        const { id } = await createTestVideo(dataSource, channel.id, {
          status,
        });
        const before = await reload(id);

        await service.recordCompletionRequest(id);
        const applied = await Promise.all([
          service.markProcessing(id),
          service.markReady(id, RESULT),
          service.markUploadExpired(id),
          service.markProcessingFailed(
            id,
            VideoFailureReason.PROCESSING_FAILED,
          ),
        ]);

        expect(applied).toEqual([false, false, false, false]);
        expect(await reload(id)).toEqual(before);
      },
    );

    it('should record the completion request only on drafts', async () => {
      const { id } = await createTestVideo(dataSource, channel.id);

      await service.recordCompletionRequest(id);

      expect((await reload(id)).upload_completion_requested_at).toBeInstanceOf(
        Date,
      );
    });
  });
});
