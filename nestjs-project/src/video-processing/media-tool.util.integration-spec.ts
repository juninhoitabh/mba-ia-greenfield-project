import { runMediaTool } from './media-tool.util';

describe('runMediaTool (integration)', () => {
  const limits = { timeoutMs: 5000, maxOutputBytes: 1024 };
  const node = (script: string, overrides = {}) =>
    runMediaTool(process.execPath, ['-e', script], { ...limits, ...overrides });

  it('should return output and exit code', async () => {
    await expect(
      node('process.stdout.write("out");process.stderr.write("err")'),
    ).resolves.toEqual({
      exitCode: 0,
      stdout: Buffer.from('out'),
      stderr: 'err',
    });
  });

  it('should return a failure exit code together with the output', async () => {
    await expect(
      node('process.stdout.write("reason");process.exitCode = 3'),
    ).resolves.toMatchObject({ exitCode: 3, stdout: Buffer.from('reason') });
  });

  it('should terminate a process that exceeds the time limit', async () => {
    const startedAt = Date.now();

    await expect(
      node('setInterval(() => {}, 1000)', { timeoutMs: 500 }),
    ).rejects.toThrow('exceeded 500 ms');

    expect(Date.now() - startedAt).toBeLessThan(4000);
  });

  it('should terminate a process that exceeds the output limit', async () => {
    await expect(
      node('setInterval(() => process.stdout.write("x".repeat(2048)), 10)'),
    ).rejects.toThrow('ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
  });

  it('should reject when the binary does not exist', async () => {
    await expect(
      runMediaTool('missing-binary', ['http://secret'], limits),
    ).rejects.toThrow('missing-binary failed: ENOENT');
  });
});
