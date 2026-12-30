import { randomUUID } from 'node:crypto';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import queueConfig from '../config/queue.config';
import { VideoFailureReason } from './entities/video.entity';
import {
  ProcessVideoData,
  VideoProcessingQueue,
} from './video-processing.queue';

describe('VideoProcessingQueue (integration)', () => {
  const { host, port, prefix } = queueConfig();
  // Own queue name: no other suite or worker consumes from it.
  const name = `video-processing-${randomUUID()}`;
  const options = { connection: { host, port }, prefix };
  let queue: Queue<ProcessVideoData>;
  let processingQueue: VideoProcessingQueue;

  beforeAll(() => {
    queue = new Queue(name, options);
    processingQueue = new VideoProcessingQueue(queue);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  async function failJob(videoId: string, error: Error): Promise<void> {
    const worker = new Worker(name, () => Promise.reject(error), options);
    await new Promise((resolve) => worker.once('failed', resolve));
    await worker.close();
    expect(await (await queue.getJob(videoId))!.isFailed()).toBe(true);
  }

  it('should keep a single job per video', async () => {
    const videoId = randomUUID();

    await processingQueue.enqueue(videoId);
    await processingQueue.enqueue(videoId);

    const jobs = await queue.getJobs(['waiting']);
    expect(jobs.map(({ data }) => data)).toEqual([{ videoId }]);
    expect(jobs[0].opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });
    await queue.drain();
  });

  it('should tell missing, pending and failed jobs apart', async () => {
    const videoId = randomUUID();
    await expect(processingQueue.getSituation(videoId)).resolves.toEqual({
      state: 'missing',
    });

    await processingQueue.enqueue(videoId);
    await expect(processingQueue.getSituation(videoId)).resolves.toEqual({
      state: 'pending',
    });

    await failJob(videoId, new UnrecoverableError('storage exploded'));
    await expect(processingQueue.getSituation(videoId)).resolves.toEqual({
      state: 'failed',
      reason: VideoFailureReason.PROCESSING_FAILED,
    });
  });

  it('should recognize the unsupported media failure', async () => {
    const videoId = randomUUID();
    await processingQueue.enqueue(videoId);

    await failJob(
      videoId,
      new UnrecoverableError(VideoFailureReason.UNSUPPORTED_MEDIA),
    );

    await expect(processingQueue.getSituation(videoId)).resolves.toEqual({
      state: 'failed',
      reason: VideoFailureReason.UNSUPPORTED_MEDIA,
    });
  });

  it('should fail quickly when Redis is unavailable', async () => {
    let retrying = true;
    const unreachable = new Queue<ProcessVideoData>(name, {
      connection: {
        host: '127.0.0.1',
        port: 1,
        retryStrategy: () => (retrying ? 100 : null),
      },
      prefix,
    });
    unreachable.on('error', () => undefined);
    const add = jest.spyOn(unreachable, 'add');
    const producer = new VideoProcessingQueue(unreachable);
    const videoId = randomUUID();
    const startedAt = Date.now();

    const calls = [producer.enqueue(videoId), producer.enqueue(videoId)];
    for (const call of await Promise.allSettled(calls)) {
      expect(call).toMatchObject({
        reason: new Error('Processing queue is unavailable'),
      });
    }

    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(add).toHaveBeenCalledTimes(1);
    // BullMQ cannot close a client that never connected; it ends by giving up.
    retrying = false;
  }, 10_000);
});
