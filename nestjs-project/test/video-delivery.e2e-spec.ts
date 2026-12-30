import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { requestSignedUrl } from '../src/test/storage-client';
import { createTestChannel, createTestVideo } from '../src/test/video-fixtures';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { createE2eApp } from './setup/create-e2e-app';

const METADATA = {
  width: 320,
  height: 240,
  video_codec: 'h264',
  audio_codec: null,
  bit_rate: 1000,
};

describe('Video delivery (e2e)', () => {
  const content = randomBytes(5000);
  const thumbnail = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let channel: Channel;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
  }, 30_000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await createTestChannel(dataSource);
  });

  const get = (path: string) => request(app.getHttpServer()).get(path);

  async function createReady(): Promise<Video> {
    const video = await createTestVideo(dataSource, channel.id, {
      status: VideoStatus.READY,
      original_filename: 'Férias "2026".mp4',
      size_bytes: content.length,
      duration_seconds: 2.5,
      metadata: METADATA,
    });
    video.thumbnail_key = `videos/${video.id}/thumbnail.jpg`;
    const storage = app.get(StorageService, { strict: false });
    await storage.putObject(video.storage_key, content, 'video/mp4');
    await storage.putObject(video.thumbnail_key, thumbnail, 'image/jpeg');
    return dataSource.getRepository(Video).save(video);
  }

  describe('1. Deliver a ready video', () => {
    it('1.1. returns-details', async () => {
      const video = await createReady();

      const { body } = await get(`/videos/${video.public_id}`).expect(200);

      expect(body).toEqual({
        public_id: video.public_id,
        url: `${process.env.APP_URL ?? 'http://localhost:3000'}/videos/${video.public_id}`,
        title: 'Holiday',
        duration_seconds: 2.5,
        metadata: METADATA,
        content_type: 'video/mp4',
        size_bytes: content.length,
        thumbnail_url: expect.any(String),
        channel: { name: channel.name, nickname: channel.nickname },
        created_at: video.created_at.toISOString(),
      });
      const image = await requestSignedUrl(body.thumbnail_url);
      expect(image.status).toBe(200);
      expect(image.headers['content-type']).toBe('image/jpeg');
      expect(image.body).toEqual(thumbnail);
    });

    it('1.2. streams-by-range', async () => {
      const { public_id } = await createReady();

      const { headers } = await get(`/videos/${public_id}/stream`).expect(302);
      expect(headers['cache-control']).toBe('no-store');
      expect(headers.location).toContain('X-Amz-Expires=21600');

      const partial = await requestSignedUrl(headers.location, {
        headers: { range: 'bytes=0-1023' },
      });
      expect(partial.status).toBe(206);
      expect(partial.headers['content-range']).toBe('bytes 0-1023/5000');
      expect(partial.body).toEqual(content.subarray(0, 1024));
    });

    it('1.3. downloads-original', async () => {
      const { public_id } = await createReady();

      const { headers } = await get(`/videos/${public_id}/download`).expect(
        302,
      );
      expect(headers['cache-control']).toBe('no-store');
      expect(headers.location).toContain('X-Amz-Expires=3600');

      const file = await requestSignedUrl(headers.location);
      expect(file.status).toBe(200);
      expect(file.headers['content-disposition']).toBe(
        `attachment; filename="F_rias _2026_.mp4"; filename*=UTF-8''F%C3%A9rias%20%222026%22.mp4`,
      );
      expect(file.body).toEqual(content);
    });
  });

  describe('2. Hide everything else', () => {
    it('2.1. hides-videos-not-ready', async () => {
      const ids = ['unknown-id0'];
      for (const status of [
        VideoStatus.DRAFT,
        VideoStatus.PROCESSING,
        VideoStatus.ERROR,
      ]) {
        const video = await createTestVideo(dataSource, channel.id, { status });
        ids.push(video.public_id);
      }

      for (const id of ids) {
        for (const suffix of ['', '/stream', '/download']) {
          const { body } = await get(`/videos/${id}${suffix}`).expect(404);
          expect(body.error).toBe('VIDEO_NOT_FOUND');
        }
      }
    });
  });
});
