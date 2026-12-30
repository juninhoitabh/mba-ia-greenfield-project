import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  RECONCILE_VIDEOS_JOB,
  VIDEO_RECONCILIATION_QUEUE,
} from '../videos/videos.constants';
import { VideoReconciliationService } from './video-reconciliation.service';

const INTERVAL_MS = 60_000;

@Processor(VIDEO_RECONCILIATION_QUEUE)
export class VideoReconciliationProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  constructor(
    @InjectQueue(VIDEO_RECONCILIATION_QUEUE)
    private readonly queue: Queue,
    private readonly reconciliationService: VideoReconciliationService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      RECONCILE_VIDEOS_JOB,
      { every: INTERVAL_MS },
      {
        name: RECONCILE_VIDEOS_JOB,
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    );
  }

  async process(): Promise<void> {
    await this.reconciliationService.reconcile();
  }
}
