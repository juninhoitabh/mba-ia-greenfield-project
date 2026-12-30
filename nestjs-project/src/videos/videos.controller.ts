import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import appConfig from '../config/app.config';
import { CreateVideoDto } from './dto/create-video.dto';
import { SignUploadPartsDto } from './dto/sign-upload-parts.dto';
import {
  CompletedUploadDto,
  CreatedVideoDto,
  SignedPartsDto,
  UploadStateDto,
} from './dto/video-upload-response.dto';
import { countParts } from './upload-geometry.util';
import { VideoUploadsService } from './video-uploads.service';
import {
  PART_SIZE_BYTES,
  PART_URL_EXPIRATION_SECONDS,
} from './videos.constants';

function ApiErrors(errors: Record<number, string>) {
  return applyDecorators(
    ...Object.entries(errors).map(([status, description]) =>
      ApiResponse({
        status: Number(status),
        description,
        schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
      }),
    ),
  );
}

/** The guard answers with the framework body, without a domain code. */
function ApiAuthenticated() {
  return applyDecorators(
    ApiBearerAuth('access-token'),
    ApiResponse({
      status: 401,
      description: 'Missing or invalid access token',
      schema: {
        properties: {
          message: { type: 'string', example: 'Unauthorized' },
          statusCode: { type: 'integer', example: 401 },
        },
      },
    }),
  );
}

@ApiTags('videos')
@SkipThrottle()
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    @Inject(appConfig.KEY)
    private readonly appCfg: ConfigType<typeof appConfig>,
  ) {}

  @Post()
  @ApiAuthenticated()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates a draft in the channel of the user and opens an upload in parts.',
  })
  @ApiResponse({ status: 201, type: CreatedVideoDto })
  @ApiErrors({ 400: 'Validation failed' })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreatedVideoDto> {
    const video = await this.videoUploadsService.start(user.sub, dto);
    return {
      public_id: video.public_id,
      url: this.urlOf(video.public_id),
      title: video.title,
      status: video.status,
      size_bytes: video.size_bytes,
      part_size_bytes: PART_SIZE_BYTES,
      part_count: countParts(video.size_bytes),
    };
  }

  @Get(':publicId/upload')
  @ApiAuthenticated()
  @ApiOperation({
    summary: 'Get the state of an upload',
    description:
      'Tells the owner which parts are stored and the status of the processing.',
  })
  @ApiResponse({ status: 200, type: UploadStateDto })
  @ApiErrors({ 404: 'Video not found', 410: 'Upload has expired' })
  async getUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<UploadStateDto> {
    const { video, uploadedParts } = await this.videoUploadsService.getState(
      user.sub,
      publicId,
    );
    return {
      public_id: video.public_id,
      status: video.status,
      failure_reason: video.failure_reason,
      size_bytes: video.size_bytes,
      part_size_bytes: PART_SIZE_BYTES,
      part_count: countParts(video.size_bytes),
      uploaded_parts: uploadedParts,
    };
  }

  @Post(':publicId/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiAuthenticated()
  @ApiOperation({
    summary: 'Sign upload parts',
    description:
      'Returns the addresses to send the parts straight to the object storage.',
  })
  @ApiResponse({ status: 200, type: SignedPartsDto })
  @ApiErrors({
    400: 'Validation failed or part number out of range',
    404: 'Video not found',
    409: 'Upload has already been completed',
    410: 'Upload has expired',
  })
  async signParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: SignUploadPartsDto,
  ): Promise<SignedPartsDto> {
    const parts = await this.videoUploadsService.signParts(
      user.sub,
      publicId,
      dto.part_numbers,
    );
    return { expires_in: PART_URL_EXPIRATION_SECONDS, parts };
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAuthenticated()
  @ApiOperation({
    summary: 'Complete an upload',
    description:
      'Assembles the file and starts the processing. Safe to repeat.',
  })
  @ApiResponse({ status: 202, type: CompletedUploadDto })
  @ApiErrors({
    404: 'Video not found',
    409: 'Upload has missing parts',
    410: 'Upload has expired',
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<CompletedUploadDto> {
    const { public_id, status } = await this.videoUploadsService.complete(
      user.sub,
      publicId,
    );
    return { public_id, status };
  }

  private urlOf(publicId: string): string {
    return `${this.appCfg.url}/videos/${publicId}`;
  }
}
