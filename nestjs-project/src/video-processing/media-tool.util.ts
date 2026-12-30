import { execFile } from 'node:child_process';

export interface MediaToolLimits {
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface MediaToolResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
}

/**
 * Runs a binary without a shell. Resolves when the process ends by itself,
 * whatever the exit code; rejects when it cannot start or breaks a limit.
 */
export function runMediaTool(
  command: string,
  args: string[],
  { timeoutMs, maxOutputBytes }: MediaToolLimits,
): Promise<MediaToolResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        encoding: 'buffer',
        timeout: timeoutMs,
        maxBuffer: maxOutputBytes,
        killSignal: 'SIGKILL',
      },
      (error, stdout, stderr) => {
        if (!error || typeof error.code === 'number') {
          resolve({
            exitCode: error ? Number(error.code) : 0,
            stdout,
            stderr: stderr.toString(),
          });
        } else if (error.killed && error.signal) {
          reject(new Error(`${command} exceeded ${timeoutMs} ms`));
        } else {
          // The original message carries the arguments, with the signed URL.
          reject(new Error(`${command} failed: ${error.code ?? error.signal}`));
        }
      },
    );
  });
}
