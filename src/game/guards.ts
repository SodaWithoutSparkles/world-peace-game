import {
  GameRuleError,
  type BattleObject,
  type GameState,
  type ObjectType,
  type PlayerId,
  type PlayerState,
  type RpsMove,
  type RpsRevealEntry,
} from './types.ts';

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const VALID_OBJECT_TYPES: ReadonlySet<string> = new Set(['gun', 'shield', 'wall', 'bomb']);
export const VALID_MOVES: ReadonlySet<string> = new Set(['rock', 'paper', 'scissors']);
export const VALID_PHASES: ReadonlySet<string> = new Set(['rps_commit', 'rps_reveal', 'action', 'finished']);
export const VALID_HISTORY_KINDS: ReadonlySet<string> = new Set([
  'rps_tie',
  'rps_win',
  'rps_forfeit',
  'build_castle',
  'place_object',
  'upgrade_object',
  'attack',
  'match_win',
]);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlayerId(value: unknown): value is PlayerId {
  return value === 'P1' || value === 'P2';
}

export function isRpsMove(value: unknown): value is RpsMove {
  return typeof value === 'string' && VALID_MOVES.has(value);
}

export function isObjectType(value: unknown): value is ObjectType {
  return typeof value === 'string' && VALID_OBJECT_TYPES.has(value);
}

export function isValidCommitHash(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

export function isValidRevealEntry(value: unknown): value is RpsRevealEntry {
  return (
    isPlainObject(value) &&
    isRpsMove(value.move) &&
    typeof value.nonce === 'string' &&
    value.nonce.length >= 16
  );
}

function cloneBattleObject(obj: BattleObject): BattleObject {
  return { ...obj };
}

function clonePlayerState(player: PlayerState): PlayerState {
  return {
    castle: { ...player.castle },
    objects: player.objects.map(cloneBattleObject),
  };
}

export function cloneGameState(state: GameState): GameState {
  return {
    roomId: state.roomId,
    round: state.round,
    actionCount: state.actionCount,
    phase: state.phase,
    status: state.status,
    winner: state.winner,
    pendingActionPlayer: state.pendingActionPlayer,
    commits: {
      P1: state.commits.P1,
      P2: state.commits.P2,
    },
    reveals: {
      P1: state.reveals.P1 ? { ...state.reveals.P1 } : null,
      P2: state.reveals.P2 ? { ...state.reveals.P2 } : null,
    },
    players: {
      P1: clonePlayerState(state.players.P1),
      P2: clonePlayerState(state.players.P2),
    },
    history: state.history.map((ev) => ({
      ...ev,
      moves: ev.moves ? { ...ev.moves } : undefined,
    })),
  };
}

export function resolveRpsWinner(p1Move: RpsMove, p2Move: RpsMove): PlayerId | null {
  if (!isRpsMove(p1Move) || !isRpsMove(p2Move)) {
    throw new GameRuleError('Invalid RPS move', 'INVALID_MOVE');
  }
  if (p1Move === p2Move) {
    return null;
  }
  if (
    (p1Move === 'paper' && p2Move === 'rock') ||
    (p1Move === 'rock' && p2Move === 'scissors') ||
    (p1Move === 'scissors' && p2Move === 'paper')
  ) {
    return 'P1';
  }
  return 'P2';
}
