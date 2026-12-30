import { Injectable } from '@nestjs/common';
import { VideoMetadata } from '../videos/entities/video.entity';
import { runMediaTool } from './media-tool.util';

/** FFmpeg codes for unreadable data and for a format outside the allowlist. */
const UNSUPPORTED_ERROR_CODES = [-1094995529, -22];
const PROBE_LIMITS = { timeoutMs: 60_000, maxOutputBytes: 1024 ** 2 };
const THUMBNAIL_LIMITS = { timeoutMs: 120_000, maxOutputBytes: 10 * 1024 ** 2 };
const THUMBNAIL_POSITION = 0.1;
const THUMBNAIL_MAX_WIDTH = 1280;

export interface MediaSource {
  url: string;
  contentType: string;
}

export interface MediaInfo {
  duration_seconds: number;
  metadata: VideoMetadata;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
}

interface ProbeFormat {
  duration?: string;
  bit_rate?: string;
  tags?: { major_brand?: string };
}

interface ProbeOutput {
  error?: { code: number; string: string };
  format?: ProbeFormat;
  streams?: ProbeStream[];
}

const WEBM_CODECS = ['vp8', 'vp9', 'av1', 'vorbis', 'opus'];

interface AcceptedContainer {
  /** FFmpeg reads the whole family of the container with one format. */
  format: string;
  /** Tells the declared container from the others of the same family. */
  matches(format: ProbeFormat, tracks: ProbeStream[]): boolean;
}

const CONTAINERS: Record<string, AcceptedContainer> = {
  // QuickTime files have the `qt` brand, or none.
  'video/mp4': {
    format: 'mov',
    matches: ({ tags }) =>
      !['qt', undefined].includes(tags?.major_brand?.trim()),
  },
  // WebM is Matroska restricted to some codecs.
  'video/webm': {
    format: 'matroska',
    matches: (_, tracks) =>
      tracks.every(({ codec_name }) => WEBM_CODECS.includes(codec_name!)),
  },
};

/** The file itself is the problem, so trying again cannot help. */
export class UnsupportedMediaError extends Error {}

@Injectable()
export class MediaInspectorService {
  async inspect(source: MediaSource): Promise<MediaInfo> {
    const { exitCode, stdout } = await runMediaTool(
      'ffprobe',
      [
        ...['-v', 'error', '-of', 'json'],
        ...['-show_error', '-show_format', '-show_streams'],
        ...this.inputOf(source),
      ],
      PROBE_LIMITS,
    );
    const {
      error,
      format = {},
      streams = [],
    } = JSON.parse(stdout.toString()) as ProbeOutput;

    if (error && UNSUPPORTED_ERROR_CODES.includes(error.code)) {
      throw new UnsupportedMediaError(error.string);
    }
    if (error || exitCode !== 0) {
      throw new Error(`ffprobe failed: ${error?.string ?? exitCode}`);
    }

    const tracks = streams.filter(
      ({ codec_type, disposition }) =>
        ['video', 'audio'].includes(codec_type!) && !disposition?.attached_pic,
    );
    const video = tracks.find(({ codec_type }) => codec_type === 'video');
    if (!video?.codec_name || !video.width || !video.height) {
      throw new UnsupportedMediaError('No video stream');
    }
    if (!CONTAINERS[source.contentType].matches(format, tracks)) {
      throw new UnsupportedMediaError('Container is not the declared one');
    }
    const duration = Number(format.duration);
    if (!(duration > 0)) throw new UnsupportedMediaError('No duration');

    const audio = tracks.find(({ codec_type }) => codec_type === 'audio');
    return {
      duration_seconds: duration,
      metadata: {
        width: video.width,
        height: video.height,
        video_codec: video.codec_name,
        audio_codec: audio?.codec_name ?? null,
        bit_rate: Number(format.bit_rate) || null,
      },
    };
  }

  async createThumbnail(
    source: MediaSource,
    durationSeconds: number,
  ): Promise<Buffer> {
    const { exitCode, stdout, stderr } = await runMediaTool(
      'ffmpeg',
      [
        ...['-nostdin', '-v', 'error'],
        ...['-ss', String(durationSeconds * THUMBNAIL_POSITION)],
        ...this.inputOf(source),
        ...['-map', '0:V:0', '-frames:v', '1'],
        ...['-vf', `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-2`],
        ...['-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1'],
      ],
      THUMBNAIL_LIMITS,
    );
    if (exitCode !== 0 || stdout.length === 0) {
      const reason = stderr.replaceAll(source.url, 'input').trim();
      throw new Error(`ffmpeg created no thumbnail: ${reason}`);
    }
    return stdout;
  }

  /**
   * The file is untrusted: the allowlists keep it from being read as a
   * playlist or from making FFmpeg open other addresses or local files.
   */
  private inputOf({ url, contentType }: MediaSource): string[] {
    return [
      ...['-protocol_whitelist', 'http,https,tcp,tls'],
      ...['-format_whitelist', CONTAINERS[contentType].format],
      ...['-i', url],
    ];
  }
}
