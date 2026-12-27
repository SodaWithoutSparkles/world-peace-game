import { submitRpsCommit, submitRpsReveal } from '../game/engine.ts';
import { canonicalizeJson } from '../game/hash.ts';
import {
  CommitTamperError,
  type GamePhase,
  type GameState,
  type PlayerId,
} from '../game/types.ts';
import type { WireMessage } from './types.ts';

export type RematchStatus = 'idle' | 'sent' | 'received' | 'accepted' | 'declined';
export type RematchMessage = Extract<WireMessage, { type: 'rematch' }>;

export const PHASE_RANK: Record<GamePhase, number> = {
  rps_commit: 0,
  rps_reveal: 1,
  action: 2,
  finished: 3,
};

export function generateClientId(bytes = 16): string {
  if (!Number.isInteger(bytes) || bytes < 8) {
    throw new RangeError('Client ID byte length must be an integer >= 8');
  }
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    out += buf[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function isPlayerId(value: unknown): value is PlayerId {
  return value === 'P1' || value === 'P2';
}

export function isWireMessageShape(raw: unknown): raw is WireMessage {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.clientId !== 'string' || record.clientId.length === 0) {
    return false;
  }
  if (!isPlayerId(record.sender)) {
    return false;
  }
  if (record.matchId !== undefined && (typeof record.matchId !== 'string' || !/^[a-f0-9]{32}$/.test(record.matchId))) {
    return false;
  }
  if (record.type === 'rematch') {
    return typeof record.requestId === 'string' && /^[a-f0-9]{32}$/.test(record.requestId) &&
      (record.decision === 'request' || record.decision === 'accept' || record.decision === 'decline');
  }
  return (
    record.type === 'hello' ||
    record.type === 'delta' ||
    record.type === 'heartbeat_hash' ||
    record.type === 'sync_request' ||
    record.type === 'sync_state'
  );
}

export function compareProgress(a: GameState, b: GameState): number {
  if (a.round !== b.round) {
    return a.round > b.round ? 1 : -1;
  }
  const rankA = PHASE_RANK[a.phase];
  const rankB = PHASE_RANK[b.phase];
  if (rankA !== rankB) {
    return rankA > rankB ? 1 : -1;
  }
  if (a.actionCount !== b.actionCount) {
    return a.actionCount > b.actionCount ? 1 : -1;
  }
  return 0;
}

export function canAttemptCommutativeRpsMerge(local: GameState, remote: GameState): boolean {
  if (local.status !== 'playing' || remote.status !== 'playing') {
    return false;
  }
  if (local.roomId !== remote.roomId || local.round !== remote.round) {
    return false;
  }
  if (local.actionCount !== remote.actionCount) {
    return false;
  }
  const localIsRps = local.phase === 'rps_commit' || local.phase === 'rps_reveal';
  const remoteIsRps = remote.phase === 'rps_commit' || remote.phase === 'rps_reveal';
  if (!localIsRps || !remoteIsRps) {
    return false;
  }
  if (
    canonicalizeJson(local.players) !== canonicalizeJson(remote.players) ||
    canonicalizeJson(local.history) !== canonicalizeJson(remote.history)
  ) {
    return false;
  }
  const p1CommitConflict =
    local.commits.P1 !== null &&
    remote.commits.P1 !== null &&
    local.commits.P1 !== remote.commits.P1;
  const p2CommitConflict =
    local.commits.P2 !== null &&
    remote.commits.P2 !== null &&
    local.commits.P2 !== remote.commits.P2;
  return !p1CommitConflict && !p2CommitConflict;
}

export async function tryCommutativeRpsMerge(
  local: GameState,
  remote: GameState,
): Promise<
  | { kind: 'ok'; state: GameState }
  | { kind: 'tampered'; error: Error }
  | { kind: 'skip' }
> {
  let merged = local;
  const players: readonly PlayerId[] = ['P1', 'P2'];

  try {
    for (let i = 0; i < players.length; i += 1) {
      const playerId = players[i];
      const remoteCommit = remote.commits[playerId];
      if (
        merged.phase === 'rps_commit' &&
        merged.commits[playerId] === null &&
        remoteCommit !== null
      ) {
        merged = submitRpsCommit(merged, {
          playerId,
          round: merged.round,
          commitHash: remoteCommit,
        });
      }
    }

    if (merged.phase === 'rps_reveal') {
      for (let i = 0; i < players.length; i += 1) {
        const playerId = players[i];
        const remoteReveal = remote.reveals[playerId];
        if (
          merged.phase === 'rps_reveal' &&
          merged.reveals[playerId] === null &&
          remoteReveal !== null
        ) {
          merged = await submitRpsReveal(merged, {
            playerId,
            round: merged.round,
            move: remoteReveal.move,
            nonce: remoteReveal.nonce,
          });
        }
      }
    }
    return { kind: 'ok', state: merged };
  } catch (err) {
    if (err instanceof CommitTamperError) {
      return { kind: 'tampered', error: err };
    }
    return { kind: 'skip' };
  }
}
