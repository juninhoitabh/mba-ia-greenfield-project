import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';

export interface StorageResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/**
 * Plays the client that receives a signed URL. The public address only exists
 * outside Docker, so the connection goes to the internal endpoint while the
 * signed `Host` header is preserved.
 */
export function requestSignedUrl(
  signedUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer;
  } = {},
): Promise<StorageResponse> {
  const target = new URL(signedUrl);
  const internal = new URL(process.env.S3_ENDPOINT ?? 'http://minio:9000');
  const { method = 'GET', headers = {}, body } = options;

  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: internal.hostname,
        port: internal.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: {
          ...headers,
          host: target.host,
          ...(body && { 'content-length': String(body.length) }),
        },
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('error', reject);
        incoming.on('end', () =>
          resolve({
            status: incoming.statusCode!,
            headers: incoming.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}
