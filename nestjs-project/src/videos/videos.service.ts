import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueViolationOnColumn } from '../common/database/unique-violation.util';
import {
  Video,
  VideoFailureReason,
  VideoMetadata,
  VideoStatus,
} from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoNotFoundException } from './videos.exceptions';

const MAX_PUBLIC_ID_ATTEMPTS = 3;

export type NewVideo = Pick<
  Video,
  | 'id'
  | 'channel_id'
  | 'title'
  | 'original_filename'
  | 'content_type'
  | 'size_bytes'
  | 'storage_key'
  | 'upload_id'
>;

export interface ProcessingResult {
  duration_seconds: number;
  metadata: VideoMetadata;
  thumbnail_key: string;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  async createDraft(data: NewVideo): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videoRepository.create({
        ...data,
        public_id: generatePublicId(),
      });
      try {
        // Fills the generated columns. Reading the row again could fail after
        // the draft exists, and the caller would discard its upload.
        await this.videoRepository.insert(video);
        return video;
      } catch (err) {
        if (
          attempt === MAX_PUBLIC_ID_ATTEMPTS ||
          !isUniqueViolationOnColumn(err, 'public_id')
        ) {
          throw err;
        }
      }
    }
  }

  async findById(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ id });
  }

  async findOwned(publicId: string, userId: string): Promise<Video> {
    const video = await this.videoRepository.findOneBy({
      public_id: publicId,
      channel: { user_id: userId },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  async findReady(publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, status: VideoStatus.READY },
      relations: { channel: true },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /** Videos whose flow should have advanced on its own, but did not. */
  async findStalled(olderThanSeconds: number): Promise<Video[]> {
    return this.videoRepository
      .createQueryBuilder('video')
      .where(`video.updated_at < now() - make_interval(secs => :seconds)`, {
        seconds: olderThanSeconds,
      })
      .andWhere(
        `(video.status = :processing OR (video.status = :draft AND video.upload_completion_requested_at IS NOT NULL))`,
        { processing: VideoStatus.PROCESSING, draft: VideoStatus.DRAFT },
      )
      .orderBy('video.updated_at', 'ASC')
      .getMany();
  }

  async recordCompletionRequest(id: string): Promise<void> {
    await this.videoRepository.update(
      { id, status: VideoStatus.DRAFT },
      { upload_completion_requested_at: new Date() },
    );
  }

  // Each transition only applies from the expected status and reports whether
  // it did, so concurrent or repeated calls never overwrite a later status.

  async markProcessing(id: string): Promise<boolean> {
    return this.transition(id, VideoStatus.DRAFT, {
      status: VideoStatus.PROCESSING,
    });
  }

  async markReady(id: string, result: ProcessingResult): Promise<boolean> {
    return this.transition(id, VideoStatus.PROCESSING, {
      status: VideoStatus.READY,
      ...result,
    });
  }

  async markUploadExpired(id: string): Promise<boolean> {
    return this.transition(id, VideoStatus.DRAFT, {
      status: VideoStatus.ERROR,
      failure_reason: VideoFailureReason.UPLOAD_EXPIRED,
    });
  }

  async markProcessingFailed(
    id: string,
    reason: VideoFailureReason,
  ): Promise<boolean> {
    return this.transition(id, VideoStatus.PROCESSING, {
      status: VideoStatus.ERROR,
      failure_reason: reason,
    });
  }

  private async transition(
    id: string,
    from: VideoStatus,
    changes: Partial<Omit<Video, 'channel'>>,
  ): Promise<boolean> {
    const { affected } = await this.videoRepository.update(
      { id, status: from },
      changes,
    );
    return affected === 1;
  }
}
