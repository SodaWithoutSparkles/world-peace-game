import {
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  CommitTamperError,
  GameRuleError,
  type PlayerId,
  type RpsMove,
} from '../game/types.ts';
import type { RuleErrorCode } from '../i18n/messages.ts';
import { generateClientId } from '../net/sync.ts';
import {
  DEFAULT_MQTT_BROKERS,
  DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_TIMEOUT_MS,
} from '../net/types.ts';

export interface PendingRpsSecret {
  round: number;
  move: RpsMove;
  nonce: string;
}

export function getSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function roleStorageKey(roomId: string): string {
  return `wp_role:${roomId}`;
}

function clientStorageKey(roomId: string): string {
  return `wp_client:${roomId}`;
}

function pendingStorageKey(roomId: string, playerId: PlayerId): string {
  return `wp_pending:${roomId}:${playerId}`;
}

function startedStorageKey(roomId: string): string {
  return `wp_started:${roomId}`;
}

// A missing key is a private room. An empty value is a public room awaiting admission.
export function loadPublicPeer(roomId: string): string | null {
  return getSessionStorage()?.getItem(`wp_public_peer:${roomId}`) ?? null;
}

export function savePublicPeer(roomId: string, peerClientId = ''): void {
  try {
    getSessionStorage()?.setItem(`wp_public_peer:${roomId}`, peerClientId);
  } catch {
    // The current session still keeps its in-memory peer lock.
  }
}

export function loadStoredStarted(roomId: string): boolean {
  return getSessionStorage()?.getItem(startedStorageKey(roomId)) === '1';
}

export function saveStoredStarted(roomId: string, started: boolean): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    if (started) storage.setItem(startedStorageKey(roomId), '1');
    else storage.removeItem(startedStorageKey(roomId));
  } catch {
    // Ignore storage errors
  }
}

export function loadStoredRole(roomId: string): PlayerId | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  const val = storage.getItem(roleStorageKey(roomId));
  return val === 'P1' || val === 'P2' ? val : null;
}

export function saveStoredRole(roomId: string, role: PlayerId): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(roleStorageKey(roomId), role);
  } catch {
    // Ignore storage errors
  }
}

export function loadOrCreateClientId(roomId: string): string {
  const storage = getSessionStorage();
  if (storage) {
    const existing = storage.getItem(clientStorageKey(roomId));
    if (existing && existing.length >= 16) {
      return existing;
    }
  }
  const fresh = generateClientId(16);
  if (storage) {
    try {
      storage.setItem(clientStorageKey(roomId), fresh);
    } catch {
      // Ignore storage errors
    }
  }
  return fresh;
}

export function loadPendingRps(roomId: string, playerId: PlayerId, expectedRound: number): PendingRpsSecret | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(pendingStorageKey(roomId, playerId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRpsSecret>;
    if (
      typeof parsed.round === 'number' &&
      parsed.round === expectedRound &&
      (parsed.move === 'rock' || parsed.move === 'paper' || parsed.move === 'scissors') &&
      typeof parsed.nonce === 'string' &&
      parsed.nonce.length >= 16
    ) {
      return {
        round: parsed.round,
        move: parsed.move,
        nonce: parsed.nonce,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function savePendingRps(roomId: string, playerId: PlayerId, secret: PendingRpsSecret | null): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const key = pendingStorageKey(roomId, playerId);
    if (secret === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(secret));
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearRoomPendingRps(roomId: string): void {
  savePendingRps(roomId, 'P1', null);
  savePendingRps(roomId, 'P2', null);
  const storage = getSessionStorage();
  if (!storage) return;
  const prefix = `wp_pending:${roomId}:`;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const k = storage.key(i);
    if (k && k.startsWith(prefix)) {
      storage.removeItem(k);
    }
  }
}

export function parseNetworkOverridesFromQuery(): {
  webrtcTimeoutMs: number;
  mqttConnectTimeoutMs: number;
  mqttBrokers: string[];
  mqttBrokersExplicit: boolean;
} {
  const params = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : new URLSearchParams();

  const rawTimeout = Number(params.get('webrtcTimeoutMs'));
  const webrtcTimeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 50
      ? Math.round(rawTimeout)
      : DEFAULT_WEBRTC_TIMEOUT_MS;

  const rawMqttTimeout = Number(params.get('mqttConnectTimeoutMs'));
  const mqttConnectTimeoutMs =
    Number.isFinite(rawMqttTimeout) && rawMqttTimeout >= 500
      ? Math.round(rawMqttTimeout)
      : DEFAULT_MQTT_CONNECT_TIMEOUT_MS;

  const rawBrokers = params.get('mqttBrokers') ?? '';
  const parsedBrokers = rawBrokers
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    webrtcTimeoutMs,
    mqttConnectTimeoutMs,
    mqttBrokers: parsedBrokers.length > 0 ? parsedBrokers : [...DEFAULT_MQTT_BROKERS],
    mqttBrokersExplicit: parsedBrokers.length > 0,
  };
}

export function resolveConfiguredNetworkSettings(
  webrtcTimeoutDraft: string,
  mqttBrokersDraft: string,
): {
  webrtcTimeoutMs: number;
  mqttBrokers: string[];
  mqttConnectAll: boolean;
} {
  const parsedTimeout = Number(webrtcTimeoutDraft.trim());
  const webrtcTimeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout >= 50
      ? Math.round(parsedTimeout)
      : DEFAULT_WEBRTC_TIMEOUT_MS;

  const brokers = mqttBrokersDraft
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  return {
    webrtcTimeoutMs,
    mqttBrokers: brokers.length > 0 ? brokers : [...DEFAULT_MQTT_BROKERS],
    mqttConnectAll: brokers.length > 1,
  };
}

export function classifyErrorCode(error: unknown): RuleErrorCode {
  if (error instanceof CommitTamperError) return 'CommitTamperError';
  if (error instanceof CastleIncompleteError) return 'CastleIncompleteError';
  if (error instanceof CastleAlreadyCompleteError) return 'CastleAlreadyCompleteError';
  if (error instanceof GameRuleError) return 'GameRuleError';
  if (error instanceof Error) {
    if (error.name === 'CommitTamperError') return 'CommitTamperError';
    if (error.name === 'CastleIncompleteError') return 'CastleIncompleteError';
    if (error.name === 'CastleAlreadyCompleteError') return 'CastleAlreadyCompleteError';
    if (error.name === 'GameRuleError') return 'GameRuleError';
  }
  return 'NetworkError';
}
