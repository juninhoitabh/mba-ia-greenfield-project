export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';
export const VIDEO_RECONCILIATION_QUEUE = 'video-reconciliation';
export const RECONCILE_VIDEOS_JOB = 'reconcile-videos';

export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 ** 3;
export const PART_SIZE_BYTES = 64 * 1024 ** 2;
export const PART_URL_EXPIRATION_SECONDS = 60 * 60;
export const THUMBNAIL_URL_EXPIRATION_SECONDS = 60 * 60;
export const DOWNLOAD_URL_EXPIRATION_SECONDS = 60 * 60;
/** Playback keeps requesting ranges, so the address outlives long videos. */
export const STREAM_URL_EXPIRATION_SECONDS = 6 * 60 * 60;
export const MAX_PARTS_PER_REQUEST = 100;

export const ACCEPTED_CONTENT_TYPES = ['video/mp4', 'video/webm'] as const;
