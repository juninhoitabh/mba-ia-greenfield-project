import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VIDEO_RECONCILIATION_QUEUE } from '../videos/videos.constants';
import { VideosModule } from '../videos/videos.module';
import { MediaInspectorService } from './media-inspector.service';
import { VideoReconciliationProcessor } from './video-reconciliation.processor';
import { VideoReconciliationService } from './video-reconciliation.service';
import { VideoProcessor } from './video.processor';

/** Consumers of the video queues. Imported only by the worker. */
@Module({
  imports: [
    BullModule.registerQueue({ name: VIDEO_RECONCILIATION_QUEUE }),
    StorageModule,
    VideosModule,
  ],
  providers: [
    MediaInspectorService,
    VideoProcessor,
    VideoReconciliationService,
    VideoReconciliationProcessor,
  ],
})
export class VideoProcessingModule {}
