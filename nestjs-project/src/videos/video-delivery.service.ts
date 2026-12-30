import { Injectable } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  DOWNLOAD_URL_EXPIRATION_SECONDS,
  STREAM_URL_EXPIRATION_SECONDS,
  THUMBNAIL_URL_EXPIRATION_SECONDS,
} from './videos.constants';
import { VideosService } from './videos.service';

/** Addresses of ready videos. The bytes always come from the object storage. */
@Injectable()
export class VideoDeliveryService {
  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
  ) {}

  async getDetails(
    publicId: string,
  ): Promise<{ video: Video; thumbnailUrl: string }> {
    const video = await this.videosService.findReady(publicId);
    const thumbnailUrl = await this.storageService.signPublicRead(
      video.thumbnail_key!,
      THUMBNAIL_URL_EXPIRATION_SECONDS,
    );
    return { video, thumbnailUrl };
  }

  async getStreamUrl(publicId: string): Promise<string> {
    const { storage_key } = await this.videosService.findReady(publicId);
    return this.storageService.signPublicRead(
      storage_key,
      STREAM_URL_EXPIRATION_SECONDS,
    );
  }

  async getDownloadUrl(publicId: string): Promise<string> {
    const { storage_key, original_filename } =
      await this.videosService.findReady(publicId);
    return this.storageService.signPublicRead(
      storage_key,
      DOWNLOAD_URL_EXPIRATION_SECONDS,
      original_filename,
    );
  }
}
