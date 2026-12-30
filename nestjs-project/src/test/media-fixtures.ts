import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMediaTool } from '../video-processing/media-tool.util';

const LIMITS = { timeoutMs: 30_000, maxOutputBytes: 1024 ** 2 };

export const MP4_OUTPUT = [
  ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
  ...['-f', 'mp4'],
];
export const WEBM_OUTPUT = ['-c:v', 'libvpx', '-f', 'webm'];

export function videoInput(size = '320x240', seconds = 2): string[] {
  return ['-f', 'lavfi', '-i', `testsrc=size=${size}:duration=${seconds}`];
}

export function audioInput(seconds = 2): string[] {
  return ['-f', 'lavfi', '-i', `sine=duration=${seconds}`];
}

/** Writes to a file because the containers need to seek to store the duration. */
export async function generateMedia(...args: string[]): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'media-'));
  try {
    const output = join(directory, 'output');
    const { exitCode, stderr } = await runMediaTool(
      'ffmpeg',
      ['-v', 'error', ...args, output],
      LIMITS,
    );
    if (exitCode !== 0) throw new Error(stderr);
    return await readFile(output);
  } finally {
    await rm(directory, { recursive: true });
  }
}
