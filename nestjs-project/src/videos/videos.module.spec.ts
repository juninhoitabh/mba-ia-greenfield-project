import { Test } from '@nestjs/testing';
import { InfrastructureModule } from '../infrastructure.module';
import { UsersModule } from '../users/users.module';
import { VideoProcessingQueue } from './video-processing.queue';
import { VideoUploadsService } from './video-uploads.service';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

describe('VideosModule', () => {
  it('should compile and export its services', async () => {
    const module = await Test.createTestingModule({
      imports: [InfrastructureModule, UsersModule, VideosModule],
    }).compile();

    for (const service of [
      VideosService,
      VideoUploadsService,
      VideoProcessingQueue,
    ]) {
      expect(module.get(service)).toBeInstanceOf(service);
    }
    await module.close();
  }, 30_000);
});
