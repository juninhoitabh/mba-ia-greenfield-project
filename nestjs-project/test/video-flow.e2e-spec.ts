import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  audioInput,
  generateMedia,
  MP4_OUTPUT,
  videoInput,
} from '../src/test/media-fixtures';
import { requestSignedUrl } from '../src/test/storage-client';
import { createTestChannel } from '../src/test/video-fixtures';
import {
  PART_SIZE_BYTES,
  VIDEO_PROCESSING_QUEUE,
} from '../src/videos/videos.constants';
import { WorkerModule } from '../src/worker.module';
import { bearerOf, createE2eApp } from './setup/create-e2e-app';

/** Grows a video beyond one part with an ISO BMFF box that players skip. */
function withPadding(video: Buffer, size: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(size, 0);
  header.write('free', 4, 'latin1');
  return Buffer.concat([video, header, randomBytes(size - header.length)]);
}

describe('Video flow (e2e)', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let bearer: string;

  beforeAll(async () => {
    app = await createE2eApp();
    await app
      .get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE), { strict: false })
      .obliterate({ force: true });
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: ['error', 'warn'],
    });
    const dataSource = app.get(DataSource);
    await cleanAllTables(dataSource);
    bearer = bearerOf(app, (await createTestChannel(dataSource)).user_id);
  }, 30_000);

  afterAll(async () => {
    await worker.close();
    await app.close();
  });

  it('delivers a video sent in parts and processed by the worker', async () => {
    const server = app.getHttpServer();
    const file = withPadding(
      await generateMedia(...videoInput(), ...audioInput(), ...MP4_OUTPUT),
      PART_SIZE_BYTES,
    );

    const { body: draft } = await request(server)
      .post('/videos')
      .set('Authorization', bearer)
      .send({
        filename: 'Flow.mp4',
        content_type: 'video/mp4',
        size_bytes: file.length,
      })
      .expect(201);
    expect(draft.part_count).toBe(2);
    const base = `/videos/${draft.public_id}`;

    const { body: signed } = await request(server)
      .post(`${base}/upload/part-urls`)
      .set('Authorization', bearer)
      .send({ part_numbers: [1, 2] })
      .expect(200);
    for (const { part_number, size_bytes, url } of signed.parts) {
      const start = (part_number - 1) * draft.part_size_bytes;
      const { status } = await requestSignedUrl(url, {
        method: 'PUT',
        body: file.subarray(start, start + size_bytes),
      });
      expect(status).toBe(200);
    }
    await request(server)
      .post(`${base}/upload/complete`)
      .set('Authorization', bearer)
      .expect(202);

    let state = { status: 'processing' };
    const deadline = Date.now() + 30_000;
    while (state.status === 'processing' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const response = await request(server)
        .get(`${base}/upload`)
        .set('Authorization', bearer)
        .expect(200);
      state = response.body;
    }
    expect(state).toMatchObject({
      status: 'ready',
      failure_reason: null,
      uploaded_parts: [1, 2],
    });

    const { body: details } = await request(server).get(base).expect(200);
    expect(details).toMatchObject({
      title: 'Flow',
      metadata: {
        width: 320,
        height: 240,
        video_codec: 'h264',
        audio_codec: 'aac',
      },
    });
    expect(details.duration_seconds).toBeCloseTo(2, 0);
    const thumbnail = await requestSignedUrl(details.thumbnail_url);
    expect(thumbnail.body.subarray(0, 3)).toEqual(
      Buffer.from([0xff, 0xd8, 0xff]),
    );

    const stream = await request(server).get(`${base}/stream`).expect(302);
    // This range crosses the boundary between the two parts.
    const start = PART_SIZE_BYTES - 512;
    const partial = await requestSignedUrl(stream.headers.location, {
      headers: { range: `bytes=${start}-${start + 1023}` },
    });
    expect(partial.status).toBe(206);
    expect(partial.body.equals(file.subarray(start, start + 1024))).toBe(true);

    const download = await request(server).get(`${base}/download`).expect(302);
    const original = await requestSignedUrl(download.headers.location);
    expect(original.status).toBe(200);
    expect(original.body.equals(file)).toBe(true);
  }, 60_000);
});
