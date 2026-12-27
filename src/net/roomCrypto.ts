import { sha256Hex } from '../game/crypto.ts';
import type { EncryptedEnvelope } from './types.ts';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const GCM_IV_BYTES = 12;
const GCM_MIN_CIPHERTEXT_BYTES = 16;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return globalThis
    .btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length === 0 || !BASE64URL_RE.test(value)) {
    throw new Error('Malformed base64url field in encrypted envelope');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  if (padLen === 3) {
    throw new Error('Invalid base64url length in encrypted envelope');
  }
  const binary = globalThis.atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function mqttTopicForRoom(roomId: string): Promise<string> {
  if (typeof roomId !== 'string' || roomId.trim().length === 0) {
    throw new Error('roomId must be a non-empty string');
  }
  const hash = await sha256Hex(roomId);
  return `world-peace/v1/${hash.slice(0, 16)}`;
}

export async function deriveRoomKey(roomId: string, roomSecret: string): Promise<CryptoKey> {
  if (typeof roomId !== 'string' || roomId.length === 0) {
    throw new Error('roomId must be a non-empty string');
  }
  if (typeof roomSecret !== 'string' || roomSecret.length === 0) {
    throw new Error('roomSecret must be a non-empty string');
  }
  const keyMaterialInput = textEncoder.encode(`wp-mqtt-key-v1|${roomId}|${roomSecret}`);
  const rawKey = await globalThis.crypto.subtle.digest('SHA-256', keyMaterialInput);
  return globalThis.crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptRoomMessage<T>(
  roomId: string,
  roomSecret: string,
  payload: T,
): Promise<EncryptedEnvelope> {
  const key = await deriveRoomKey(roomId, roomSecret);
  const iv = new Uint8Array(new ArrayBuffer(GCM_IV_BYTES));
  globalThis.crypto.getRandomValues(iv);
  const aad = textEncoder.encode(roomId);
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: aad,
    },
    key,
    plaintext,
  );
  return {
    v: 1,
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(encrypted)),
  };
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.v === 1 &&
    typeof record.iv === 'string' &&
    typeof record.ct === 'string'
  );
}

export async function decryptRoomMessage<T = unknown>(
  roomId: string,
  roomSecret: string,
  envelope: unknown,
): Promise<T> {
  if (!isEncryptedEnvelope(envelope)) {
    throw new Error('Malformed encrypted envelope');
  }
  const iv = fromBase64Url(envelope.iv);
  if (iv.byteLength !== GCM_IV_BYTES) {
    throw new Error('Invalid AES-GCM IV length');
  }
  const ciphertext = fromBase64Url(envelope.ct);
  if (ciphertext.byteLength < GCM_MIN_CIPHERTEXT_BYTES) {
    throw new Error('Invalid AES-GCM ciphertext length');
  }

  const key = await deriveRoomKey(roomId, roomSecret);
  const aad = textEncoder.encode(roomId);

  let plaintextBuffer: ArrayBuffer;
  try {
    plaintextBuffer = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: aad,
      },
      key,
      ciphertext,
    );
  } catch {
    throw new Error('Failed to decrypt room message: invalid secret, roomId, or tampered payload');
  }

  const plaintext = textDecoder.decode(plaintextBuffer);
  return JSON.parse(plaintext) as T;
}
