import { Injectable, Logger } from '@nestjs/common';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VideoProcessingQueue } from '../videos/video-processing.queue';
import { VideoUploadsService } from '../videos/video-uploads.service';
import { VideosService } from '../videos/videos.service';

const STALLED_AFTER_SECONDS = 60;

/** Moves on the videos whose flow stopped between storage, database and queue. */
@Injectable()
export class VideoReconciliationService {
  private readonly logger = new Logger(VideoReconciliationService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly videoUploadsService: VideoUploadsService,
    private readonly processingQueue: VideoProcessingQueue,
  ) {}

  async reconcile(): Promise<void> {
    const videos = await this.videosService.findStalled(STALLED_AFTER_SECONDS);
    for (const video of videos) {
      try {
        await this.repair(video);
      } catch (error) {
        this.logger.warn(
          `Could not reconcile video ${video.id}: ${String(error)}`,
        );
      }
    }
  }

  private async repair(video: Video): Promise<void> {
    if (video.status === VideoStatus.DRAFT) {
      return this.videoUploadsService.finalize(video);
    }

    const situation = await this.processingQueue.getSituation(video.id);
    if (situation.state === 'missing') {
      await this.processingQueue.enqueue(video.id);
    } else if (situation.state === 'failed') {
      await this.videosService.markProcessingFailed(video.id, situation.reason);
    }
  }
}
