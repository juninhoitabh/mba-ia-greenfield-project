import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { VideoFailureReason } from './entities/video.entity';
import { PROCESS_VIDEO_JOB, VIDEO_PROCESSING_QUEUE } from './videos.constants';

const ENQUEUE_TIMEOUT_MS = 3000;

export interface ProcessVideoData {
  videoId: string;
}

export type ProcessingSituation =
  | { state: 'missing' }
  | { state: 'pending' }
  | { state: 'failed'; reason: VideoFailureReason };

export function failureReasonOf(
  job: Pick<Job, 'failedReason'>,
): VideoFailureReason {
  return job.failedReason === String(VideoFailureReason.UNSUPPORTED_MEDIA)
    ? VideoFailureReason.UNSUPPORTED_MEDIA
    : VideoFailureReason.PROCESSING_FAILED;
}

@Injectable()
export class VideoProcessingQueue {
  /** Not yet answered by Redis; repeated calls wait for the same one. */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoData>,
  ) {}

  /** The job ID is the video ID, so enqueueing again never duplicates the work. */
  async enqueue(videoId: string): Promise<void> {
    const added = this.pending.get(videoId) ?? this.add(videoId);

    // BullMQ waits indefinitely for Redis; an HTTP request cannot.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Processing queue is unavailable')),
        ENQUEUE_TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([added, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async getSituation(videoId: string): Promise<ProcessingSituation> {
    const job = await this.queue.getJob(videoId);
    if (!job) return { state: 'missing' };
    return (await job.isFailed())
      ? { state: 'failed', reason: failureReasonOf(job) }
      : { state: 'pending' };
  }

  private add(videoId: string): Promise<unknown> {
    const added = this.queue
      .add(
        PROCESS_VIDEO_JOB,
        { videoId },
        {
          jobId: videoId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
        },
      )
      .finally(() => this.pending.delete(videoId));
    this.pending.set(videoId, added);
    return added;
  }
}
