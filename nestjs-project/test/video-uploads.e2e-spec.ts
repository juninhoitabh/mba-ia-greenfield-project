import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { requestSignedUrl } from '../src/test/storage-client';
import { createTestChannel } from '../src/test/video-fixtures';
import { Video } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/videos.constants';
import { bearerOf, createE2eApp } from './setup/create-e2e-app';

const PART_SIZE = 67108864;
const MAX_SIZE = 10737418240;

describe('Video uploads (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let queue: Queue;
  let channel: Channel;
  let bearer: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    queue = app.get(getQueueToken(VIDEO_PROCESSING_QUEUE), { strict: false });
  }, 30_000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    channel = await createTestChannel(dataSource);
    bearer = bearerOf(app, channel.user_id);
  });

  const create = (overrides: object = {}) =>
    request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', bearer)
      .send({
        filename: 'My trip.mp4',
        content_type: 'video/mp4',
        size_bytes: 1000,
        ...overrides,
      });

  async function createDraft(size_bytes = 1000): Promise<string> {
    const { body } = await create({ size_bytes }).expect(201);
    return body.public_id;
  }

  const getState = (publicId: string, authorization = bearer) =>
    request(app.getHttpServer())
      .get(`/videos/${publicId}/upload`)
      .set('Authorization', authorization);

  const signParts = (
    publicId: string,
    part_numbers: number[],
    authorization = bearer,
  ) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/part-urls`)
      .set('Authorization', authorization)
      .send({ part_numbers });

  const complete = (publicId: string, authorization = bearer) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', authorization);

  describe('1. Start an upload', () => {
    it('1.1. creates-draft', async () => {
      const { body } = await create({ size_bytes: PART_SIZE + 1 }).expect(201);

      expect(body).toEqual({
        public_id: expect.stringMatching(/^[\w-]{11}$/),
        url: `${process.env.APP_URL ?? 'http://localhost:3000'}/videos/${body.public_id}`,
        title: 'My trip',
        status: 'draft',
        size_bytes: PART_SIZE + 1,
        part_size_bytes: PART_SIZE,
        part_count: 2,
      });
    });

    it.each([
      { size_bytes: MAX_SIZE + 1 },
      { size_bytes: 0 },
      { size_bytes: 1.5 },
      { content_type: 'video/quicktime' },
      { filename: '' },
      { filename: 'trip\u0000.mp4' },
    ])('1.2. rejects-invalid-body %j', async (overrides) => {
      const { body } = await create(overrides).expect(400);

      expect(body.error).toBe('VALIDATION_ERROR');
    });

    it('1.3. accepts-maximum-size', async () => {
      const { body } = await create({ size_bytes: MAX_SIZE }).expect(201);
      expect(body.part_count).toBe(160);

      const numbers = Array.from({ length: 160 }, (_, index) => index + 1);
      const batches = [
        await signParts(body.public_id, numbers.slice(0, 100)).expect(200),
        await signParts(body.public_id, numbers.slice(100)).expect(200),
      ];
      const parts = batches.flatMap((batch) => batch.body.parts);

      expect(parts.map(({ part_number }) => part_number)).toEqual(numbers);
      expect(new Set(parts.map(({ url }) => url)).size).toBe(160);
      expect(parts.every(({ size_bytes }) => size_bytes === PART_SIZE)).toBe(
        true,
      );
    });
  });

  describe('2. Protect the upload', () => {
    it('2.1. requires-token', async () => {
      const server = () => request(app.getHttpServer());

      for (const call of [
        () => server().post('/videos'),
        () => server().get('/videos/any/upload'),
        () => server().post('/videos/any/upload/part-urls'),
        () => server().post('/videos/any/upload/complete'),
      ]) {
        const { body } = await call().expect(401);
        expect(body).toEqual({ message: 'Unauthorized', statusCode: 401 });
      }
    });

    it('2.2. hides-from-other-users', async () => {
      const publicId = await createDraft();
      const other = await createTestChannel(dataSource);
      const stranger = bearerOf(app, other.user_id);

      for (const call of [
        () => getState(publicId, stranger),
        () => signParts(publicId, [1], stranger),
        () => complete(publicId, stranger),
      ]) {
        const { body } = await call().expect(404);
        expect(body.error).toBe('VIDEO_NOT_FOUND');
      }

      const { body } = await getState(publicId).expect(200);
      expect(body).toMatchObject({ status: 'draft', uploaded_parts: [] });
    });
  });

  describe('3. Send and complete', () => {
    it('3.1. rejects-part-out-of-range', async () => {
      const publicId = await createDraft();

      const outOfRange = await signParts(publicId, [2]).expect(400);
      expect(outOfRange.body.error).toBe('INVALID_PART_NUMBER');

      const tooMany = Array.from({ length: 101 }, (_, index) => index + 1);
      for (const invalid of [[], [1, 1], tooMany]) {
        const { body } = await signParts(publicId, invalid).expect(400);
        expect(body.error).toBe('VALIDATION_ERROR');
      }
    });

    it('3.2. completes-upload', async () => {
      const publicId = await createDraft();
      const early = await complete(publicId).expect(409);
      expect(early.body.error).toBe('UPLOAD_INCOMPLETE');

      const signed = await signParts(publicId, [1]).expect(200);
      expect(signed.body.expires_in).toBe(3600);
      const [part] = signed.body.parts;
      expect(part.size_bytes).toBe(1000);
      const stored = await requestSignedUrl(part.url, {
        method: 'PUT',
        body: randomBytes(1000),
      });
      expect(stored.status).toBe(200);
      const { body: state } = await getState(publicId).expect(200);
      expect(state).toEqual({
        public_id: publicId,
        status: 'draft',
        failure_reason: null,
        size_bytes: 1000,
        part_size_bytes: PART_SIZE,
        part_count: 1,
        uploaded_parts: [1],
      });

      for (let call = 0; call < 2; call++) {
        const { body } = await complete(publicId).expect(202);
        expect(body).toEqual({ public_id: publicId, status: 'processing' });
      }
      const late = await signParts(publicId, [1]).expect(409);
      expect(late.body.error).toBe('UPLOAD_ALREADY_COMPLETED');
    });

    it('3.3. reports-expired-upload', async () => {
      const publicId = await createDraft();
      const { storage_key, upload_id } = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: publicId });
      await app
        .get(StorageService, { strict: false })
        .abortMultipartUpload(storage_key, upload_id);

      const { body } = await complete(publicId).expect(410);
      expect(body.error).toBe('UPLOAD_EXPIRED');

      const state = await getState(publicId).expect(200);
      expect(state.body).toMatchObject({
        status: 'error',
        failure_reason: 'UPLOAD_EXPIRED',
        uploaded_parts: [],
      });
    });

    it('3.4. is-not-rate-limited', async () => {
      const publicId = await createDraft();

      for (let call = 0; call < 15; call++) {
        await getState(publicId).expect(200);
      }
    });
  });
});
