import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { createTestChannel, createTestVideo } from '../../test/video-fixtures';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createTestChannel(dataSource);
  });

  it('should store a draft when only the required columns are given', async () => {
    const { id } = await createTestVideo(dataSource, channel.id);

    const video = await dataSource.getRepository(Video).findOneByOrFail({ id });

    expect(video).toMatchObject({
      status: VideoStatus.DRAFT,
      failure_reason: null,
      upload_completion_requested_at: null,
      thumbnail_key: null,
      duration_seconds: null,
      metadata: null,
    });
    expect(video.created_at).toBeInstanceOf(Date);
  });

  it('should return sizes above 32 bits as numbers', async () => {
    const size = 10 * 1024 ** 3;
    const { id } = await createTestVideo(dataSource, channel.id, {
      size_bytes: size,
    });

    const video = await dataSource.getRepository(Video).findOneByOrFail({ id });

    expect(video.size_bytes).toBe(size);
  });

  it('should reject a repeated public_id', async () => {
    const { public_id } = await createTestVideo(dataSource, channel.id);

    await expect(
      createTestVideo(dataSource, channel.id, { public_id }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('should reject a channel that does not exist', async () => {
    await expect(
      createTestVideo(dataSource, randomUUID()),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
