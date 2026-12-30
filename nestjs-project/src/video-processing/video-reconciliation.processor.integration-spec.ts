import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { VIDEO_RECONCILIATION_QUEUE } from '../videos/videos.constants';
import { WorkerModule } from '../worker.module';
import { VideoReconciliationProcessor } from './video-reconciliation.processor';
import { VideoReconciliationService } from './video-reconciliation.service';

describe('VideoReconciliationProcessor (integration)', () => {
  async function startWorker(reconcile: () => Promise<void>) {
    const module: TestingModule = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(VideoReconciliationService)
      .useValue({ reconcile })
      .compile();
    const queue: Queue = module.get(getQueueToken(VIDEO_RECONCILIATION_QUEUE), {
      strict: false,
    });
    return { module, queue };
  }

  it('should run the service from a single scheduler across restarts', async () => {
    const first = await startWorker(() => Promise.resolve());
    await first.queue.obliterate({ force: true });
    await first.module.init();
    await first.module
      .get(VideoReconciliationProcessor, { strict: false })
      .worker.waitUntilReady();
    await first.module.close();

    let run: () => void;
    const executed = new Promise<void>((resolve) => (run = resolve));
    const second = await startWorker(() => Promise.resolve(run()));
    await second.module.init();

    const schedulers = await second.queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({
      key: 'reconcile-videos',
      every: 60_000,
    });

    // The next run is up to a minute away: bring it forward.
    const [scheduled] = await second.queue.getDelayed();
    await scheduled?.promote();
    await executed;
    await second.module.close();
  }, 30_000);
});
