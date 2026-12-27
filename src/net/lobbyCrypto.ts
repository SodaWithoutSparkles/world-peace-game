import type { Locale } from '../i18n/types.ts';
import {
  ALLOWED_LOCALES,
  LOBBY_CLOCK_SKEW_MS,
  LOBBY_HEARTBEAT_TTL_MS,
  LOBBY_MAX_AGE_MS,
  LOBBY_MAX_PAYLOAD_BYTES,
  LOBBY_MAX_SEQ,
  LOBBY_PROTOCOL_VERSION,
  parseLobbyTopicRoomId,
  ROOM_ID_RE,
  ROOM_SECRET_RE,
  SHORT_CODE_RE,
  type LobbyClosedMessage,
  type LobbyHostIdentity,
  type LobbyOpenMessage,
  type VerifiedLobbyPayload,
} from './lobbyTypes.ts';

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const OPEN_KEYS = [
  'code', 'createdAt', 'expiresAt', 'hostPub', 'locale', 'roomId',
  'roomSecret', 'seq', 'sig', 'status', 'updatedAt', 'v',
] as const;

const CLOSED_KEYS = [
  'createdAt', 'expiresAt', 'hostPub', 'roomId', 'seq', 'sig',
  'status', 'updatedAt', 'v',
] as const;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (typeof value !== 'string' || value.length === 0 || !BASE64URL_RE.test(value)) {
    return null;
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  if (padLen === 3) return null;
  try {
    const binary = globalThis.atob(padded + '='.repeat(padLen));
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function hasExactKeys(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== expected.length) return false;
  keys.sort();
  return expected.every((key, i) => keys[i] === key);
}

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function canonicalSigningInput(
  msg: Omit<LobbyOpenMessage, 'sig'> | Omit<LobbyClosedMessage, 'sig'>,
): Uint8Array<ArrayBuffer> {
  const parts = msg.status === 'open'
    ? [
        `wp-lobby-v${msg.v}`, 'open', msg.roomId, msg.roomSecret, msg.code, msg.locale,
        msg.hostPub, String(msg.seq), String(msg.createdAt), String(msg.updatedAt), String(msg.expiresAt),
      ]
    : [
        `wp-lobby-v${msg.v}`, 'closed', msg.roomId, msg.hostPub,
        String(msg.seq), String(msg.createdAt), String(msg.updatedAt), String(msg.expiresAt),
      ];
  const encoded = textEncoder.encode(parts.join('|'));
  const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  copy.set(encoded);
  return copy;
}

async function importVerifyKey(hostPub: string): Promise<CryptoKey | null> {
  const bytes = fromBase64Url(hostPub);
  if (!bytes || bytes.byteLength !== 65 || bytes[0] !== 0x04) return null;
  try {
    return await globalThis.crypto.subtle.importKey(
      'raw',
      bytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
  } catch {
    return null;
  }
}

export async function createLobbyHostIdentity(): Promise<LobbyHostIdentity> {
  const keyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey));
  return { hostPub: toBase64Url(rawPub), privateKey: keyPair.privateKey };
}

export async function signLobbyOpenMessage(
  identity: LobbyHostIdentity,
  input: {
    roomId: string;
    roomSecret: string;
    code: string;
    locale: Locale;
    seq: number;
    createdAt: number;
    updatedAt: number;
    expiresAt: number;
  },
): Promise<LobbyOpenMessage> {
  if (!ROOM_ID_RE.test(input.roomId)) throw new Error('Invalid roomId');
  if (!ROOM_SECRET_RE.test(input.roomSecret)) throw new Error('Invalid roomSecret');
  if (!SHORT_CODE_RE.test(input.code)) throw new Error('Invalid short code');
  if (!ALLOWED_LOCALES.has(input.locale)) throw new Error('Invalid locale');
  if (!Number.isSafeInteger(input.seq) || input.seq < 1 || input.seq > LOBBY_MAX_SEQ) {
    throw new Error('Invalid sequence number');
  }
  const unsigned: Omit<LobbyOpenMessage, 'sig'> = {
    v: LOBBY_PROTOCOL_VERSION,
    status: 'open',
    ...input,
    hostPub: identity.hostPub,
  };
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    canonicalSigningInput(unsigned),
  );
  return { ...unsigned, sig: toBase64Url(new Uint8Array(signature)) };
}

export async function signLobbyClosedMessage(
  identity: LobbyHostIdentity,
  input: {
    roomId: string;
    seq: number;
    createdAt: number;
    updatedAt: number;
    expiresAt: number;
  },
): Promise<LobbyClosedMessage> {
  if (!ROOM_ID_RE.test(input.roomId)) throw new Error('Invalid roomId');
  if (!Number.isSafeInteger(input.seq) || input.seq < 1 || input.seq > LOBBY_MAX_SEQ) {
    throw new Error('Invalid sequence number');
  }
  const unsigned: Omit<LobbyClosedMessage, 'sig'> = {
    v: LOBBY_PROTOCOL_VERSION,
    status: 'closed',
    ...input,
    hostPub: identity.hostPub,
  };
  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.privateKey,
    canonicalSigningInput(unsigned),
  );
  return { ...unsigned, sig: toBase64Url(new Uint8Array(signature)) };
}

export async function verifyLobbyMessage(
  topic: string,
  rawPayload: string | Uint8Array,
  now = Date.now(),
): Promise<VerifiedLobbyPayload> {
  const topicRoomId = parseLobbyTopicRoomId(topic);
  if (!topicRoomId) return { kind: 'invalid', reason: 'invalid_topic' };

  const byteLength = typeof rawPayload === 'string'
    ? textEncoder.encode(rawPayload).byteLength
    : rawPayload.byteLength;
  if (byteLength === 0) return { kind: 'clear', roomId: topicRoomId };
  if (byteLength > LOBBY_MAX_PAYLOAD_BYTES) return { kind: 'invalid', reason: 'payload_too_large' };

  const text = typeof rawPayload === 'string' ? rawPayload : textDecoder.decode(rawPayload);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'invalid', reason: 'malformed_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'invalid', reason: 'not_object' };
  }

  const record = parsed as Record<string, unknown>;
  if (record.v !== LOBBY_PROTOCOL_VERSION) return { kind: 'invalid', reason: 'bad_version' };
  if (record.status !== 'open' && record.status !== 'closed') {
    return { kind: 'invalid', reason: 'bad_status' };
  }
  if (!hasExactKeys(record, record.status === 'open' ? OPEN_KEYS : CLOSED_KEYS)) {
    return { kind: 'invalid', reason: 'unexpected_keys' };
  }
  if (typeof record.roomId !== 'string' || record.roomId !== topicRoomId) {
    return { kind: 'invalid', reason: 'topic_mismatch' };
  }
  if (typeof record.hostPub !== 'string' || typeof record.sig !== 'string') {
    return { kind: 'invalid', reason: 'bad_key_fields' };
  }
  if (
    typeof record.seq !== 'number' ||
    !Number.isSafeInteger(record.seq) ||
    record.seq < 1 ||
    record.seq > LOBBY_MAX_SEQ
  ) {
    return { kind: 'invalid', reason: 'bad_seq' };
  }
  if (!isValidTimestamp(record.createdAt) || !isValidTimestamp(record.updatedAt) || !isValidTimestamp(record.expiresAt)) {
    return { kind: 'invalid', reason: 'bad_timestamps' };
  }

  const { createdAt, updatedAt, expiresAt } = record;
  if (createdAt > now + LOBBY_CLOCK_SKEW_MS || now - createdAt > LOBBY_MAX_AGE_MS) {
    return { kind: 'invalid', reason: 'created_out_of_window' };
  }
  if (updatedAt < createdAt || updatedAt > now + LOBBY_CLOCK_SKEW_MS) {
    return { kind: 'invalid', reason: 'updated_out_of_window' };
  }
  if (expiresAt <= now) return { kind: 'invalid', reason: 'expired' };
  if (expiresAt <= updatedAt || expiresAt - updatedAt > LOBBY_HEARTBEAT_TTL_MS + LOBBY_CLOCK_SKEW_MS) {
    return { kind: 'invalid', reason: 'bad_ttl' };
  }
  if (record.status === 'open' && now - updatedAt > LOBBY_HEARTBEAT_TTL_MS) {
    return { kind: 'invalid', reason: 'stale' };
  }

  const sigBytes = fromBase64Url(record.sig);
  if (!sigBytes || sigBytes.byteLength !== 64) return { kind: 'invalid', reason: 'bad_signature_shape' };
  const key = await importVerifyKey(record.hostPub);
  if (!key) return { kind: 'invalid', reason: 'bad_pubkey' };

  if (record.status === 'open') {
    if (typeof record.roomSecret !== 'string' || !ROOM_SECRET_RE.test(record.roomSecret)) {
      return { kind: 'invalid', reason: 'bad_secret' };
    }
    if (typeof record.code !== 'string' || !SHORT_CODE_RE.test(record.code)) {
      return { kind: 'invalid', reason: 'bad_short_code' };
    }
    if (typeof record.locale !== 'string' || !ALLOWED_LOCALES.has(record.locale as Locale)) {
      return { kind: 'invalid', reason: 'bad_locale' };
    }
    const unsigned: Omit<LobbyOpenMessage, 'sig'> = {
      v: LOBBY_PROTOCOL_VERSION,
      status: 'open',
      roomId: record.roomId,
      roomSecret: record.roomSecret,
      code: record.code,
      locale: record.locale as Locale,
      hostPub: record.hostPub,
      seq: record.seq,
      createdAt,
      updatedAt,
      expiresAt,
    };
    const ok = await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sigBytes,
      canonicalSigningInput(unsigned),
    );
    return ok
      ? { kind: 'open', message: { ...unsigned, sig: record.sig } }
      : { kind: 'invalid', reason: 'invalid_signature' };
  }

  const unsigned: Omit<LobbyClosedMessage, 'sig'> = {
    v: LOBBY_PROTOCOL_VERSION,
    status: 'closed',
    roomId: record.roomId,
    hostPub: record.hostPub,
    seq: record.seq,
    createdAt,
    updatedAt,
    expiresAt,
  };
  const ok = await globalThis.crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    sigBytes,
    canonicalSigningInput(unsigned),
  );
  return ok
    ? { kind: 'closed', message: { ...unsigned, sig: record.sig } }
    : { kind: 'invalid', reason: 'invalid_signature' };
}
