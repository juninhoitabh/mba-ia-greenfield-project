import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  audioInput,
  generateMedia,
  MP4_OUTPUT,
  videoInput,
  WEBM_OUTPUT,
} from '../test/media-fixtures';
import {
  MediaInspectorService,
  MediaSource,
  UnsupportedMediaError,
} from './media-inspector.service';
import { runMediaTool } from './media-tool.util';

describe('MediaInspectorService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let inspector: MediaInspectorService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
      providers: [MediaInspectorService],
    }).compile();
    storage = module.get(StorageService);
    inspector = module.get(MediaInspectorService);
  });

  afterAll(async () => {
    await module.close();
  });

  async function store(
    body: Buffer,
    contentType = 'video/mp4',
  ): Promise<MediaSource> {
    const key = `tests/${randomUUID()}`;
    await storage.putObject(key, body, contentType);
    return { url: await storage.signInternalRead(key, 60), contentType };
  }

  async function sizeOf(image: Buffer): Promise<string> {
    // Reading the image back proves that it is a valid JPEG.
    const source = await store(image, 'image/jpeg');
    const { stdout } = await runMediaTool(
      'ffprobe',
      [
        ...['-v', 'error', '-of', 'csv=p=0'],
        ...['-show_entries', 'stream=codec_name,width,height', source.url],
      ],
      { timeoutMs: 10_000, maxOutputBytes: 1024 },
    );
    return stdout.toString().trim();
  }

  it('should read an MP4 with audio', async () => {
    const source = await store(
      await generateMedia(...videoInput(), ...audioInput(), ...MP4_OUTPUT),
    );

    const { duration_seconds, metadata } = await inspector.inspect(source);

    expect(duration_seconds).toBeCloseTo(2, 0);
    expect(metadata).toEqual({
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
      bit_rate: expect.any(Number),
    });
  });

  it('should read a WebM without audio', async () => {
    const source = await store(
      await generateMedia(...videoInput(), ...WEBM_OUTPUT),
      'video/webm',
    );

    const { duration_seconds, metadata } = await inspector.inspect(source);

    expect(duration_seconds).toBeCloseTo(2, 0);
    expect(metadata).toMatchObject({ video_codec: 'vp8', audio_codec: null });
  });

  it('should read a WebM with audio', async () => {
    const source = await store(
      await generateMedia(...videoInput(), ...audioInput(), ...WEBM_OUTPUT),
      'video/webm',
    );

    const { metadata } = await inspector.inspect(source);

    expect(metadata.audio_codec).toMatch(/^(opus|vorbis)$/);
  });

  it('should reject a video without duration', async () => {
    const source = await store(
      await generateMedia(...videoInput(), ...WEBM_OUTPUT, '-live', '1'),
      'video/webm',
    );

    await expect(inspector.inspect(source)).rejects.toThrow(
      new UnsupportedMediaError('No duration'),
    );
  });

  it.each([
    ['1920x1080', 'mjpeg,1280,720'],
    ['320x240', 'mjpeg,320,240'],
  ])('should create the thumbnail of a %s video', async (size, expected) => {
    const source = await store(
      await generateMedia(...videoInput(size), ...MP4_OUTPUT),
    );

    const thumbnail = await inspector.createThumbnail(source, 2);

    await expect(sizeOf(thumbnail)).resolves.toBe(expected);
  });

  it('should fail when no frame exists at the position', async () => {
    const source = await store(
      await generateMedia(...videoInput(), ...MP4_OUTPUT),
    );

    await expect(inspector.createThumbnail(source, 1000)).rejects.toThrow(
      'ffmpeg created no thumbnail',
    );
  });

  it('should reject a file without video', async () => {
    const source = await store(
      await generateMedia(...audioInput(), '-f', 'mp4'),
    );

    await expect(inspector.inspect(source)).rejects.toThrow(
      new UnsupportedMediaError('No video stream'),
    );
  });

  it('should reject text and a container other than the declared one', async () => {
    const mp4 = await generateMedia(...videoInput(), ...MP4_OUTPUT);

    for (const source of [
      await store(Buffer.from('this is not a video')),
      await store(mp4, 'video/webm'),
    ]) {
      await expect(inspector.inspect(source)).rejects.toThrow(
        UnsupportedMediaError,
      );
    }
  });

  it.each([
    ['QuickTime', 'video/mp4', ['-c:v', 'libx264', '-f', 'mov']],
    ['H.264 in Matroska', 'video/webm', ['-c:v', 'libx264', '-f', 'matroska']],
    [
      'a second AAC track in Matroska',
      'video/webm',
      [
        ...['-map', '0:v', '-map', '1:a', '-map', '1:a', '-c:v', 'libvpx'],
        ...['-c:a:0', 'libopus', '-c:a:1', 'aac', '-f', 'matroska'],
      ],
    ],
  ])('should reject %s declared as %s', async (_name, contentType, output) => {
    const source = await store(
      await generateMedia(...videoInput(), ...audioInput(), ...output),
      contentType,
    );

    await expect(inspector.inspect(source)).rejects.toThrow(
      new UnsupportedMediaError('Container is not the declared one'),
    );
  });

  it('should not follow the addresses of a disguised playlist', async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      received.push(request.url!);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    const source = await store(
      Buffer.from(
        `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:${port}/segment.ts\n#EXT-X-ENDLIST\n`,
      ),
    );

    try {
      await expect(inspector.inspect(source)).rejects.toThrow(
        UnsupportedMediaError,
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(received).toEqual([]);
  });

  it('should not blame the file when storage refuses the reading', async () => {
    const url = await storage.signInternalRead(`tests/${randomUUID()}`, 60);

    const failure = await inspector
      .inspect({ url, contentType: 'video/mp4' })
      .catch((error: Error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(UnsupportedMediaError);
    expect((failure as Error).message).not.toContain('X-Amz-Signature');
  });
});
