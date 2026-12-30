import { PART_SIZE_BYTES } from './videos.constants';

export function countParts(sizeBytes: number): number {
  return Math.ceil(sizeBytes / PART_SIZE_BYTES);
}

/** Every part has the same size, except the last one, which has the remainder. */
export function partSize(sizeBytes: number, partNumber: number): number {
  const start = (partNumber - 1) * PART_SIZE_BYTES;
  return Math.min(PART_SIZE_BYTES, sizeBytes - start);
}
