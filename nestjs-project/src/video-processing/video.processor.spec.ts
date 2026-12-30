import { Job, UnrecoverableError } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from '../videos/entities/video.entity';
import { ProcessVideoData } from '../videos/video-processing.queue';
import { VideosService } from '../videos/videos.service';
import {
  MediaInspectorService,
  UnsupportedMediaError,
} from './media-inspector.service';
import { VideoProcessor } from './video.processor';

describe('VideoProcessor', () => {
  const info = { duration_seconds: 2, metadata: {} };
  const job = {
    id: 'video-id',
    data: { videoId: 'video-id' },
  } as Job<ProcessVideoData>;
  const videos = {
    findById: jest.fn(),
    markReady: jest.fn(),
    markProcessingFailed: jest.fn(),
  };
  const storage = { signInternalRead: jest.fn(), putObject: jest.fn() };
  const inspector = { inspect: jest.fn(), createThumbnail: jest.fn() };
  let processor: VideoProcessor;

  beforeEach(() => {
    jest.resetAllMocks();
    videos.findById.mockResolvedValue({
      id: 'video-id',
      status: VideoStatus.PROCESSING,
    } as Video);
    inspector.inspect.mockResolvedValue(info);
    processor = new VideoProcessor(
      videos as unknown as VideosService,
      storage as unknown as StorageService,
      inspector as unknown as MediaInspectorService,
    );
  });

  it.each([
    null,
    { status: VideoStatus.DRAFT },
    { status: VideoStatus.READY },
    { status: VideoStatus.ERROR },
  ])('should ignore %j', async (video) => {
    videos.findById.mockResolvedValue(video);

    await processor.process(job);

    expect(inspector.inspect).not.toHaveBeenCalled();
    expect(videos.markReady).not.toHaveBeenCalled();
  });

  it('should not retry unsupported media', async () => {
    inspector.inspect.mockRejectedValue(new UnsupportedMediaError('text'));

    await expect(processor.process(job)).rejects.toThrow(
      new UnrecoverableError(VideoFailureReason.UNSUPPORTED_MEDIA),
    );
  });

  it('should let other failures be retried', async () => {
    const failure = new Error('timeout');
    inspector.inspect.mockRejectedValue(failure);

    await expect(processor.process(job)).rejects.toBe(failure);
  });

  it('should not be ready before the thumbnail is stored', async () => {
    storage.putObject.mockRejectedValue(new Error('storage is down'));

    await expect(processor.process(job)).rejects.toThrow('storage is down');

    expect(videos.markReady).not.toHaveBeenCalled();
  });

  it('should record the failure only after the last attempt', async () => {
    const error = new Error('timeout');

    await processor.onFailed(job, error);
    await processor.onFailed(undefined, error);
    expect(videos.markProcessingFailed).not.toHaveBeenCalled();

    await processor.onFailed(
      { ...job, finishedOn: 1, failedReason: 'timeout' } as typeof job,
      error,
    );
    expect(videos.markProcessingFailed).toHaveBeenCalledWith(
      'video-id',
      VideoFailureReason.PROCESSING_FAILED,
    );
  });

  it('should survive a database failure while recording the error', async () => {
    videos.markProcessingFailed.mockRejectedValue(new Error('database down'));

    await expect(
      processor.onFailed(
        { ...job, finishedOn: 1, failedReason: 'timeout' } as typeof job,
        new Error('timeout'),
      ),
    ).resolves.toBeUndefined();
  });
});
