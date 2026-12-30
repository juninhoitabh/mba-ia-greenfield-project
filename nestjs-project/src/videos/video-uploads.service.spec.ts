import { Test } from '@nestjs/testing';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingQueue } from './video-processing.queue';
import { VideoUploadsService } from './video-uploads.service';
import {
  UploadExpiredException,
  UploadIncompleteException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

const PART = { partNumber: 1, etag: '"etag"', size: 10 };

describe('VideoUploadsService', () => {
  const calls: string[] = [];
  const track = (name: string, result?: unknown) =>
    jest.fn(() => {
      calls.push(name);
      return Promise.resolve(result);
    });
  const video = {
    id: 'video-id',
    status: VideoStatus.DRAFT,
    size_bytes: 10,
    storage_key: 'videos/video-id/original',
    upload_id: 'upload-id',
  } as Video;

  async function setup(storage: Record<string, jest.Mock>) {
    calls.length = 0;
    const videos = {
      recordCompletionRequest: track('record'),
      markProcessing: track('processing', true),
      markUploadExpired: track('expired', true),
    };
    const queue = { enqueue: track('enqueue') };
    const module = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        { provide: VideosService, useValue: videos },
        { provide: ChannelsService, useValue: {} },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingQueue, useValue: queue },
      ],
    }).compile();
    return { service: module.get(VideoUploadsService), videos, queue };
  }

  it('should record the request before asking storage to assemble', async () => {
    const { service } = await setup({
      listParts: track('list', [PART]),
      completeMultipartUpload: track('assemble', true),
    });

    await service.finalize(video);

    expect(calls).toEqual([
      'list',
      'record',
      'assemble',
      'processing',
      'enqueue',
    ]);
  });

  it('should accept a file assembled by another call between the reads', async () => {
    const { service } = await setup({
      listParts: track('list', [PART]),
      completeMultipartUpload: track('assemble', false),
      getObjectSize: track('size', 10),
    });

    await service.finalize(video);

    expect(calls.slice(-2)).toEqual(['processing', 'enqueue']);
  });

  it('should not enqueue when another call already applied the transition', async () => {
    const { service, videos, queue } = await setup({
      listParts: track('list', null),
      getObjectSize: track('size', 10),
    });
    videos.markProcessing.mockResolvedValueOnce(false);

    await service.finalize(video);

    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('should expire only when storage confirms that nothing exists', async () => {
    const { service, videos } = await setup({
      listParts: track('list', null),
      getObjectSize: track('size', null),
    });

    await expect(service.finalize(video)).rejects.toThrow(
      UploadExpiredException,
    );
    expect(videos.markUploadExpired).toHaveBeenCalledWith(video.id);
  });

  it.each(['listParts', 'getObjectSize'])(
    'should propagate a transient failure of %s without changing the video',
    async (operation) => {
      const failure = new Error('timeout');
      const { service } = await setup({
        listParts: track('list', null),
        getObjectSize: track('size', null),
        [operation]: jest.fn().mockRejectedValue(failure),
      });

      await expect(service.finalize(video)).rejects.toBe(failure);
      expect(calls).not.toContain('expired');
      expect(calls).not.toContain('processing');
    },
  );

  it('should reject missing parts before recording the request', async () => {
    const { service } = await setup({
      listParts: track('list', [{ ...PART, size: 9 }]),
    });

    await expect(service.finalize(video)).rejects.toThrow(
      UploadIncompleteException,
    );
    expect(calls).toEqual(['list']);
  });
});
