import type { PlayerId, RpsMove } from './types.ts';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateNonce(bytes = 16): string {
  if (!Number.isInteger(bytes) || bytes < 8) {
    throw new RangeError('Nonce byte length must be an integer >= 8');
  }
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = textEncoder.encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function computeCommitHash(
  roomId: string,
  round: number,
  playerId: PlayerId,
  move: RpsMove,
  nonce: string,
): Promise<string> {
  const preimage = `rps-v1|${roomId}|${round}|${playerId}|${move}|${nonce}`;
  return sha256Hex(preimage);
}

export async function verifyCommitHash(
  roomId: string,
  round: number,
  playerId: PlayerId,
  move: RpsMove,
  nonce: string,
  expectedCommitHash: string,
): Promise<boolean> {
  if (!SHA256_HEX_RE.test(expectedCommitHash)) {
    return false;
  }
  const computed = await computeCommitHash(roomId, round, playerId, move, nonce);
  return computed === expectedCommitHash;
}
