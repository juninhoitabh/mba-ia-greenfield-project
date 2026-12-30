import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { parse } from 'path';
import { ChannelsService } from '../channels/channels.service';
import { StorageService, StoredPart } from '../storage/storage.service';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from './entities/video.entity';
import { countParts, partSize } from './upload-geometry.util';
import { VideoProcessingQueue } from './video-processing.queue';
import { PART_URL_EXPIRATION_SECONDS } from './videos.constants';
import {
  InvalidPartNumberException,
  UploadAlreadyCompletedException,
  UploadExpiredException,
  UploadIncompleteException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

export interface UploadRequest {
  filename: string;
  content_type: string;
  size_bytes: number;
}

export interface SignedPart {
  part_number: number;
  size_bytes: number;
  url: string;
}

function hasExpired(video: Video): boolean {
  return video.failure_reason === VideoFailureReason.UPLOAD_EXPIRED;
}

function onlyComplete(video: Video, parts: StoredPart[]): StoredPart[] {
  return parts.filter(
    ({ partNumber, size }) => size === partSize(video.size_bytes, partNumber),
  );
}

@Injectable()
export class VideoUploadsService {
  private readonly logger = new Logger(VideoUploadsService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly processingQueue: VideoProcessingQueue,
  ) {}

  async start(userId: string, request: UploadRequest): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const id = randomUUID();
    const storageKey = `videos/${id}/original`;
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      request.content_type,
    );

    try {
      return await this.videosService.createDraft({
        id,
        channel_id: channel.id,
        title: parse(request.filename).name,
        original_filename: request.filename,
        content_type: request.content_type,
        size_bytes: request.size_bytes,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (error) {
      await this.discardUpload(storageKey, uploadId);
      throw error;
    }
  }

  async signParts(
    userId: string,
    publicId: string,
    partNumbers: number[],
  ): Promise<SignedPart[]> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (hasExpired(video)) throw new UploadExpiredException();
    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadAlreadyCompletedException();
    }
    const partCount = countParts(video.size_bytes);
    if (partNumbers.some((partNumber) => partNumber > partCount)) {
      throw new InvalidPartNumberException();
    }

    return Promise.all(
      partNumbers.map(async (partNumber) => {
        const size = partSize(video.size_bytes, partNumber);
        return {
          part_number: partNumber,
          size_bytes: size,
          url: await this.storageService.signPartUpload(
            video.storage_key,
            video.upload_id,
            { partNumber, size },
            PART_URL_EXPIRATION_SECONDS,
          ),
        };
      }),
    );
  }

  async getState(
    userId: string,
    publicId: string,
  ): Promise<{ video: Video; uploadedParts: number[] }> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (hasExpired(video)) return { video, uploadedParts: [] };

    if (video.status === VideoStatus.DRAFT) {
      const parts = await this.storageService.listParts(
        video.storage_key,
        video.upload_id,
      );
      if (parts) {
        const uploadedParts = onlyComplete(video, parts).map(
          ({ partNumber }) => partNumber,
        );
        return { video, uploadedParts };
      }
      if (!(await this.isAssembled(video))) throw new UploadExpiredException();
    }

    const allParts = Array.from(
      { length: countParts(video.size_bytes) },
      (_, index) => index + 1,
    );
    return { video, uploadedParts: allParts };
  }

  /** Safe to repeat: returns the current video when there is nothing left to do. */
  async complete(userId: string, publicId: string): Promise<Video> {
    const video = await this.videosService.findOwned(publicId, userId);
    if (hasExpired(video)) throw new UploadExpiredException();

    if (video.status === VideoStatus.DRAFT) {
      await this.finalize(video);
    } else if (video.status === VideoStatus.PROCESSING) {
      await this.processingQueue.enqueue(video.id);
    }
    return this.videosService.findOwned(publicId, userId);
  }

  /**
   * Turns the stored parts into the final file and hands it to the processing.
   * Also called by the reconciliation, so it must work from any interruption
   * point: the storage state decides what is still missing.
   */
  async finalize(video: Video): Promise<void> {
    await this.assemble(video);
    if (await this.videosService.markProcessing(video.id)) {
      await this.processingQueue.enqueue(video.id);
    }
  }

  private async assemble(video: Video): Promise<void> {
    const parts = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    if (parts) {
      const complete = onlyComplete(video, parts);
      if (complete.length !== countParts(video.size_bytes)) {
        throw new UploadIncompleteException();
      }
      await this.videosService.recordCompletionRequest(video.id);
      const assembled = await this.storageService.completeMultipartUpload(
        video.storage_key,
        video.upload_id,
        complete,
      );
      if (assembled) return;
    }

    // The upload no longer exists: it was either finished or discarded.
    // Only the object tells which one.
    if (!(await this.isAssembled(video))) {
      await this.videosService.markUploadExpired(video.id);
      throw new UploadExpiredException();
    }
  }

  private async isAssembled(video: Video): Promise<boolean> {
    const size = await this.storageService.getObjectSize(video.storage_key);
    return size === video.size_bytes;
  }

  /** Best effort: storage also discards abandoned uploads by itself. */
  private async discardUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(key, uploadId);
    } catch (error) {
      this.logger.warn(`Could not discard upload of ${key}: ${String(error)}`);
    }
  }
}
