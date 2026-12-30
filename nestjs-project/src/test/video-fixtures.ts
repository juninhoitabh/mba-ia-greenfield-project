import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';

export async function createTestChannel(
  dataSource: DataSource,
): Promise<Channel> {
  const suffix = randomUUID().slice(0, 8);
  const user = await dataSource.getRepository(User).save({
    email: `owner_${suffix}@example.com`,
    password: 'hashed',
  });
  return dataSource.getRepository(Channel).save({
    name: `Owner ${suffix}`,
    nickname: `owner_${suffix}`,
    user_id: user.id,
  });
}

export async function createTestVideo(
  dataSource: DataSource,
  channelId: string,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const id = randomUUID();
  return dataSource.getRepository(Video).save({
    id,
    channel_id: channelId,
    public_id: generatePublicId(),
    title: 'Holiday',
    original_filename: 'Holiday.mp4',
    content_type: 'video/mp4',
    size_bytes: 1000,
    storage_key: `videos/${id}/original`,
    upload_id: 'upload-id',
    ...overrides,
  });
}
