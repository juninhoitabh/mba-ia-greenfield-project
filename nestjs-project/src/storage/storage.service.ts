import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';

export interface StoredPart {
  partNumber: number;
  etag: string;
  size: number;
}

function isNoSuchUpload(error: unknown): boolean {
  return error instanceof S3ServiceException && error.name === 'NoSuchUpload';
}

function attachmentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly bucket: string;
  private readonly client: S3Client;
  /** Signs URLs with the address clients can reach. Never sends requests. */
  private readonly publicSigner: S3Client;

  constructor(
    @Inject(storageConfig.KEY) config: ConfigType<typeof storageConfig>,
  ) {
    this.bucket = config.bucket;
    this.client = this.createClient(config, config.endpoint);
    this.publicSigner = this.createClient(config, config.publicEndpoint);
  }

  onModuleDestroy(): void {
    this.client.destroy();
    this.publicSigner.destroy();
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const { UploadId } = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    return UploadId!;
  }

  /** The signature only accepts a body of exactly `size` bytes. */
  async signPartUpload(
    key: string,
    uploadId: string,
    part: { partNumber: number; size: number },
    expiresIn: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicSigner,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: part.partNumber,
        ContentLength: part.size,
      }),
      { expiresIn, signableHeaders: new Set(['host', 'content-length']) },
    );
  }

  /** Returns `null` when the multipart upload does not exist (finished or discarded). */
  async listParts(key: string, uploadId: string): Promise<StoredPart[] | null> {
    try {
      const { Parts = [] } = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
      return Parts.map((part) => ({
        partNumber: part.PartNumber!,
        etag: part.ETag!,
        size: part.Size!,
      }));
    } catch (error) {
      if (isNoSuchUpload(error)) return null;
      throw error;
    }
  }

  /** Returns `false` when the multipart upload does not exist (finished or discarded). */
  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: StoredPart[],
  ): Promise<boolean> {
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((part) => ({
              PartNumber: part.partNumber,
              ETag: part.etag,
            })),
          },
        }),
      );
      return true;
    } catch (error) {
      if (isNoSuchUpload(error)) return false;
      throw error;
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /** Returns `null` only when storage confirms that the object does not exist. */
  async getObjectSize(key: string): Promise<number | null> {
    try {
      const { ContentLength } = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return ContentLength!;
    } catch (error) {
      if (error instanceof NotFound) return null;
      throw error;
    }
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /** Address for processes inside the Compose network. */
  async signInternalRead(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn },
    );
  }

  /** Address for clients. With `downloadName`, storage answers as an attachment. */
  async signPublicRead(
    key: string,
    expiresIn: number,
    downloadName?: string,
  ): Promise<string> {
    return getSignedUrl(
      this.publicSigner,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition:
          downloadName === undefined
            ? undefined
            : attachmentDisposition(downloadName),
      }),
      { expiresIn },
    );
  }

  private createClient(
    config: ConfigType<typeof storageConfig>,
    endpoint: string,
  ): S3Client {
    return new S3Client({
      endpoint,
      region: config.region,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      forcePathStyle: true,
      // Without limits, a silent storage would hold requests and jobs forever.
      requestHandler: {
        connectionTimeout: 3000,
        requestTimeout: 20_000,
        throwOnRequestTimeout: true,
        // The request limit ends with the headers; this one covers the body.
        socketTimeout: 20_000,
      },
      // Otherwise presigned uploads carry the checksum of an empty body.
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }
}
