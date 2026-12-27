import type { Locale } from '../i18n/types.ts';

// v2 hosts confirm their selected guest in the room hello.
export const LOBBY_PROTOCOL_VERSION = 2;
export const LOBBY_TOPIC_PREFIX = `world-peace/v${LOBBY_PROTOCOL_VERSION}/lobby`;
export const LOBBY_WILDCARD_TOPIC = `${LOBBY_TOPIC_PREFIX}/+`;

export const LOBBY_MAX_PAYLOAD_BYTES = 1024;
export const LOBBY_MAX_ROOMS = 50;
export const LOBBY_HEARTBEAT_INTERVAL_MS = 20_000;
export const LOBBY_HEARTBEAT_TTL_MS = 60_000;
export const LOBBY_MAX_AGE_MS = 30 * 60_000;
export const LOBBY_CLOCK_SKEW_MS = 60_000;
export const LOBBY_MAX_SEQ = 1_000_000;
export const LOBBY_RATE_WINDOW_MS = 60_000;
export const LOBBY_MAX_UPDATES_PER_WINDOW = 12;

export const SHORT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SHORT_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
export const ROOM_ID_RE = /^wp-[a-f0-9]{12}$/;
export const ROOM_SECRET_RE = /^[a-f0-9]{32}$/;
export const LOBBY_TOPIC_RE = new RegExp(`^${LOBBY_TOPIC_PREFIX}/(wp-[a-f0-9]{12})$`);
export const ALLOWED_LOCALES = new Set<Locale>(['zh-hant', 'zh-hans', 'en']);

export interface LobbyOpenMessage {
  v: typeof LOBBY_PROTOCOL_VERSION;
  status: 'open';
  roomId: string;
  roomSecret: string;
  code: string;
  locale: Locale;
  hostPub: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  sig: string;
}

export interface LobbyClosedMessage {
  v: typeof LOBBY_PROTOCOL_VERSION;
  status: 'closed';
  roomId: string;
  hostPub: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  sig: string;
}

export type SignedLobbyMessage = LobbyOpenMessage | LobbyClosedMessage;

export interface LobbyEntry {
  roomId: string;
  roomSecret: string;
  code: string;
  locale: Locale;
  hostPub: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface LobbyHostIdentity {
  hostPub: string;
  privateKey: CryptoKey;
}

export type VerifiedLobbyPayload =
  | { kind: 'open'; message: LobbyOpenMessage }
  | { kind: 'closed'; message: LobbyClosedMessage }
  | { kind: 'clear'; roomId: string }
  | { kind: 'invalid'; reason: string };

export interface DirectoryApplyResult {
  changed: boolean;
  accepted: boolean;
  reason?: string;
}

export function generateShortCode(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) {
    raw += SHORT_CODE_ALPHABET[bytes[i] % SHORT_CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function lobbyTopicForRoom(roomId: string): string {
  if (!ROOM_ID_RE.test(roomId)) {
    throw new Error(`Invalid roomId for public lobby: ${roomId}`);
  }
  return `${LOBBY_TOPIC_PREFIX}/${roomId}`;
}

export function parseLobbyTopicRoomId(topic: string): string | null {
  if (typeof topic !== 'string') {
    return null;
  }
  const match = LOBBY_TOPIC_RE.exec(topic);
  return match ? match[1] : null;
}
