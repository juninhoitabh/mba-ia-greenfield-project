import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import {
  VideoFailureReason,
  VideoStatus,
} from '../videos/entities/video.entity';
import {
  failureReasonOf,
  ProcessVideoData,
} from '../videos/video-processing.queue';
import { VIDEO_PROCESSING_QUEUE } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import {
  MediaInspectorService,
  UnsupportedMediaError,
} from './media-inspector.service';

const SOURCE_URL_EXPIRATION_SECONDS = 15 * 60;

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaInspector: MediaInspectorService,
  ) {
    super();
  }

  async process({ data }: Job<ProcessVideoData>): Promise<void> {
    const video = await this.videosService.findById(data.videoId);
    if (video?.status !== VideoStatus.PROCESSING) return;

    const source = {
      url: await this.storageService.signInternalRead(
        video.storage_key,
        SOURCE_URL_EXPIRATION_SECONDS,
      ),
      contentType: video.content_type,
    };
    try {
      const info = await this.mediaInspector.inspect(source);
      const thumbnail = await this.mediaInspector.createThumbnail(
        source,
        info.duration_seconds,
      );
      const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
      await this.storageService.putObject(
        thumbnailKey,
        thumbnail,
        'image/jpeg',
      );
      await this.videosService.markReady(video.id, {
        ...info,
        thumbnail_key: thumbnailKey,
      });
    } catch (error) {
      if (error instanceof UnsupportedMediaError) {
        throw new UnrecoverableError(VideoFailureReason.UNSUPPORTED_MEDIA);
      }
      throw error;
    }
  }

  /** Nobody awaits this event; the reconciliation repairs what fails here. */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoData> | undefined,
    error: Error,
  ): Promise<void> {
    this.logger.warn(`Job ${job?.id} failed: ${error.message}`);
    const willRetry = !job?.finishedOn;
    if (willRetry) return;

    try {
      await this.videosService.markProcessingFailed(
        job.data.videoId,
        failureReasonOf(job),
      );
    } catch (updateError) {
      this.logger.error(
        `Could not record the failure of video ${job.data.videoId}: ${String(updateError)}`,
      );
    }
  }
}
