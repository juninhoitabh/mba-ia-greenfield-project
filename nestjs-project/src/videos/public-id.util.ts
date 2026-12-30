import { randomBytes } from 'crypto';

// 8 bytes give exactly 11 base64url characters, the length of the column.
const PUBLIC_ID_BYTES = 8;

export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
