import { randomBytes, randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { requestSignedUrl } from '../test/storage-client';
import { StorageService } from './storage.service';

// S3 requires at least 5 MiB in every part except the last one.
const FIRST_PART_SIZE = 5 * 1024 * 1024;

describe('StorageService (integration)', () => {
  let storage: StorageService;
  let key: string;

  beforeAll(() => {
    storage = new StorageService(storageConfig());
  });

  afterAll(() => {
    storage.onModuleDestroy();
  });

  beforeEach(() => {
    key = `tests/${randomUUID()}`;
  });

  async function sendPart(
    uploadId: string,
    partNumber: number,
    body: Buffer,
    signedSize = body.length,
  ) {
    const url = await storage.signPartUpload(
      key,
      uploadId,
      { partNumber, size: signedSize },
      60,
    );
    return requestSignedUrl(url, { method: 'PUT', body });
  }

  it('should assemble parts sent directly to signed URLs', async () => {
    const first = randomBytes(FIRST_PART_SIZE);
    const last = randomBytes(1000);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    expect((await sendPart(uploadId, 1, first)).status).toBe(200);
    expect((await sendPart(uploadId, 2, last)).status).toBe(200);
    const parts = await storage.listParts(key, uploadId);
    expect(parts!.map(({ partNumber, size }) => [partNumber, size])).toEqual([
      [1, FIRST_PART_SIZE],
      [2, 1000],
    ]);
    await expect(
      storage.completeMultipartUpload(key, uploadId, parts!),
    ).resolves.toBe(true);

    await expect(storage.getObjectSize(key)).resolves.toBe(
      FIRST_PART_SIZE + 1000,
    );
    const stored = await requestSignedUrl(
      await storage.signPublicRead(key, 60),
    );
    expect(stored.headers['content-type']).toBe('video/mp4');
    expect(stored.body.equals(Buffer.concat([first, last]))).toBe(true);
  });

  it('should reject a part whose size differs from the signed one', async () => {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const response = await sendPart(uploadId, 1, Buffer.alloc(11), 10);

    expect(response.status).toBe(403);
    await expect(storage.listParts(key, uploadId)).resolves.toEqual([]);
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should accept the preflight of a browser on another origin', async () => {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.signPartUpload(
      key,
      uploadId,
      { partNumber: 1, size: 10 },
      60,
    );

    const preflight = await requestSignedUrl(url, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:3001',
        'access-control-request-method': 'PUT',
      },
    });

    expect(preflight.status).toBeLessThan(300);
    expect(preflight.headers['access-control-allow-origin']).toMatch(
      /^(\*|http:\/\/localhost:3001)$/,
    );
    expect(preflight.headers['access-control-allow-methods']).toContain('PUT');
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should report a discarded upload as nonexistent', async () => {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listParts(key, uploadId)).resolves.toBeNull();
    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"abc"', size: 10 },
      ]),
    ).resolves.toBe(false);
    await expect(storage.getObjectSize(key)).resolves.toBeNull();
  });

  it('should propagate errors that do not prove absence', async () => {
    const denied = new StorageService({
      ...storageConfig(),
      secretKey: 'wrong-secret',
    });

    await expect(denied.getObjectSize(key)).rejects.toThrow();
    await expect(denied.listParts(key, 'any')).rejects.toThrow();
    denied.onModuleDestroy();
  });

  it('should serve partial content for range requests', async () => {
    const content = randomBytes(500);
    await storage.putObject(key, content, 'video/mp4');

    const response = await requestSignedUrl(
      await storage.signPublicRead(key, 60),
      { headers: { range: 'bytes=0-99' } },
    );

    expect(response.status).toBe(206);
    expect(response.headers['content-range']).toBe('bytes 0-99/500');
    expect(response.body.equals(content.subarray(0, 100))).toBe(true);
  });

  it('should serve downloads with the given name', async () => {
    await storage.putObject(key, Buffer.from('x'), 'video/mp4');
    const name = `Férias "2026" 100%.mp4`;

    const response = await requestSignedUrl(
      await storage.signPublicRead(key, 60, name),
    );

    const disposition = response.headers['content-disposition']!;
    expect(disposition).toMatch(/^attachment; filename="F_rias _2026_ 100_/);
    expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(name);
  });

  it('should sign internal reads with the Compose address', async () => {
    await storage.putObject(key, Buffer.from('internal'), 'text/plain');

    const url = await storage.signInternalRead(key, 60);

    expect(new URL(url).origin).toBe(storageConfig().endpoint);
    await expect((await fetch(url)).text()).resolves.toBe('internal');
  });
});
