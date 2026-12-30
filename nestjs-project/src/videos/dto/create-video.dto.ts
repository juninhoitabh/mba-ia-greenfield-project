import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  ACCEPTED_CONTENT_TYPES,
  MAX_VIDEO_SIZE_BYTES,
} from '../videos.constants';

export class CreateVideoDto {
  @ApiProperty({ example: 'my-trip.mp4', minLength: 1, maxLength: 255 })
  @IsString()
  @Length(1, 255)
  @Matches(/^\P{Cc}*$/u, {
    message: 'filename must not contain control characters',
  })
  filename: string;

  @ApiProperty({ enum: ACCEPTED_CONTENT_TYPES })
  @IsIn(ACCEPTED_CONTENT_TYPES)
  content_type: string;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: MAX_VIDEO_SIZE_BYTES })
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  size_bytes: number;
}
