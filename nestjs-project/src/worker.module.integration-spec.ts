import { Test } from '@nestjs/testing';
import { VideoReconciliationProcessor } from './video-processing/video-reconciliation.processor';
import { VideoProcessor } from './video-processing/video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule (integration)', () => {
  it('should start consuming both queues and close', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init();

    const workers = [
      module.get(VideoProcessor, { strict: false }).worker,
      module.get(VideoReconciliationProcessor, { strict: false }).worker,
    ];
    await Promise.all(workers.map((worker) => worker.waitUntilReady()));
    expect(workers.every((worker) => worker.isRunning())).toBe(true);

    await module.close();
    expect(workers.some((worker) => worker.isRunning())).toBe(false);
  }, 30_000);
});
