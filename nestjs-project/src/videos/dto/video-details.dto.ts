import { ApiProperty } from '@nestjs/swagger';

class VideoMetadataDto {
  @ApiProperty({ type: 'integer', example: 1920 })
  width: number;

  @ApiProperty({ type: 'integer', example: 1080 })
  height: number;

  @ApiProperty({ example: 'h264' })
  video_codec: string;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiProperty({ type: 'integer', nullable: true })
  bit_rate: number | null;
}

class VideoChannelDto {
  @ApiProperty()
  name: string;

  @ApiProperty()
  nickname: string;
}

export class VideoDetailsDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ example: 'http://localhost:3000/videos/dQw4w9WgXcQ' })
  url: string;

  @ApiProperty({ example: 'my-trip' })
  title: string;

  @ApiProperty({ example: 93.4 })
  duration_seconds: number;

  @ApiProperty()
  metadata: VideoMetadataDto;

  @ApiProperty({ example: 'video/mp4' })
  content_type: string;

  @ApiProperty({ type: 'integer' })
  size_bytes: number;

  @ApiProperty({ description: 'Presigned address, valid for 1 hour' })
  thumbnail_url: string;

  @ApiProperty()
  channel: VideoChannelDto;

  @ApiProperty()
  created_at: Date;
}
