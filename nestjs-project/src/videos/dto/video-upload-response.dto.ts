import { ApiProperty } from '@nestjs/swagger';
import { VideoFailureReason, VideoStatus } from '../entities/video.entity';

export class CreatedVideoDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ example: 'http://localhost:3000/videos/dQw4w9WgXcQ' })
  url: string;

  @ApiProperty({ example: 'my-trip' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ type: 'integer' })
  size_bytes: number;

  @ApiProperty({
    type: 'integer',
    description: 'Size of every part, except the last one',
  })
  part_size_bytes: number;

  @ApiProperty({ type: 'integer' })
  part_count: number;
}

export class UploadStateDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ enum: VideoStatus })
  status: VideoStatus;

  @ApiProperty({ enum: VideoFailureReason, nullable: true })
  failure_reason: VideoFailureReason | null;

  @ApiProperty({ type: 'integer' })
  size_bytes: number;

  @ApiProperty({ type: 'integer' })
  part_size_bytes: number;

  @ApiProperty({ type: 'integer' })
  part_count: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'integer' },
    description: 'Part numbers already stored with the right size',
  })
  uploaded_parts: number[];
}

export class SignedPartDto {
  @ApiProperty({ type: 'integer' })
  part_number: number;

  @ApiProperty({
    type: 'integer',
    description: 'Exact size the PUT must send',
  })
  size_bytes: number;

  @ApiProperty({ description: 'Presigned PUT address in the object storage' })
  url: string;
}

export class SignedPartsDto {
  @ApiProperty({ type: 'integer', description: 'Validity in seconds' })
  expires_in: number;

  @ApiProperty({ type: [SignedPartDto] })
  parts: SignedPartDto[];
}

export class CompletedUploadDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;
}
