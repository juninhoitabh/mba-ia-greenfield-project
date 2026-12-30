import { Module } from '@nestjs/common';
import { InfrastructureModule } from './infrastructure.module';
import { UsersModule } from './users/users.module';
import { VideoProcessingModule } from './video-processing/video-processing.module';

@Module({
  // UsersModule registers the User entity, required by the relation of Channel.
  imports: [InfrastructureModule, UsersModule, VideoProcessingModule],
})
export class WorkerModule {}
