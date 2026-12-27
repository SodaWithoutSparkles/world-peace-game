import { applyPlayerAction } from './actions.ts';
import { computeCommitHash } from './crypto.ts';
import {
  SHA256_HEX_RE,
  cloneGameState,
  isPlayerId,
  isRpsMove,
  resolveRpsWinner,
} from './guards.ts';
import {
  CommitTamperError,
  GameRuleError,
  type GameOp,
  type GameState,
  type PlayerId,
  type RpsMove,
} from './types.ts';

export { applyPlayerAction, resolveRpsWinner };
export { validateGameState } from './validate.ts';

export function createInitialGameState(roomId: string): GameState {
  if (typeof roomId !== 'string' || roomId.trim().length === 0) {
    throw new GameRuleError('roomId must be a non-empty string', 'INVALID_ROOM_ID');
  }
  return {
    roomId,
    round: 1,
    actionCount: 0,
    phase: 'rps_commit',
    status: 'playing',
    winner: null,
    pendingActionPlayer: null,
    commits: { P1: null, P2: null },
    reveals: { P1: null, P2: null },
    players: {
      P1: {
        castle: { charsBuilt: 0, hp: 0, destroyed: false },
        objects: [],
      },
      P2: {
        castle: { charsBuilt: 0, hp: 0, destroyed: false },
        objects: [],
      },
    },
    history: [],
  };
}

export function submitRpsCommit(
  state: GameState,
  input: { playerId: PlayerId; round: number; commitHash: string },
): GameState {
  const { playerId, round, commitHash } = input;
  if (state.status === 'finished' || state.phase !== 'rps_commit') {
    throw new GameRuleError('Cannot submit RPS commit outside rps_commit phase', 'INVALID_PHASE');
  }
  if (!isPlayerId(playerId)) {
    throw new GameRuleError('Invalid playerId', 'INVALID_PLAYER');
  }
  if (round !== state.round) {
    throw new GameRuleError(`Commit round ${round} does not match current round ${state.round}`, 'WRONG_ROUND');
  }
  if (state.commits[playerId] !== null) {
    throw new GameRuleError(`Player ${playerId} has already committed for round ${round}`, 'DUPLICATE_COMMIT');
  }
  if (typeof commitHash !== 'string' || !SHA256_HEX_RE.test(commitHash)) {
    throw new GameRuleError('commitHash must be a 64-character lowercase hex SHA-256 string', 'INVALID_COMMIT_HASH');
  }

  const next = cloneGameState(state);
  next.commits[playerId] = commitHash;
  if (next.commits.P1 !== null && next.commits.P2 !== null) {
    next.phase = 'rps_reveal';
  }
  return next;
}

export async function submitRpsReveal(
  state: GameState,
  input: { playerId: PlayerId; round: number; move: RpsMove; nonce: string },
): Promise<GameState> {
  const { playerId, round, move, nonce } = input;
  if (state.status === 'finished' || state.phase !== 'rps_reveal') {
    throw new GameRuleError('Cannot submit RPS reveal outside rps_reveal phase', 'INVALID_PHASE');
  }
  if (!isPlayerId(playerId)) {
    throw new GameRuleError('Invalid playerId', 'INVALID_PLAYER');
  }
  if (round !== state.round) {
    throw new GameRuleError(`Reveal round ${round} does not match current round ${state.round}`, 'WRONG_ROUND');
  }
  if (state.reveals[playerId] !== null) {
    throw new GameRuleError(`Player ${playerId} has already revealed for round ${round}`, 'DUPLICATE_REVEAL');
  }
  if (!isRpsMove(move)) {
    throw new GameRuleError('Invalid RPS move', 'INVALID_MOVE');
  }
  if (typeof nonce !== 'string' || nonce.length < 16) {
    throw new GameRuleError('Nonce must be a string of at least 16 characters', 'INVALID_NONCE');
  }
  const committedHash = state.commits[playerId];
  if (committedHash === null) {
    throw new GameRuleError(`Missing commit for player ${playerId}`, 'MISSING_COMMIT');
  }

  const expectedHash = await computeCommitHash(state.roomId, round, playerId, move, nonce);
  if (expectedHash !== committedHash) {
    throw new CommitTamperError();
  }

  const next = cloneGameState(state);
  next.reveals[playerId] = { move, nonce };

  const p1Reveal = next.reveals.P1;
  const p2Reveal = next.reveals.P2;
  if (p1Reveal !== null && p2Reveal !== null) {
    const moves: Record<PlayerId, RpsMove> = {
      P1: p1Reveal.move,
      P2: p2Reveal.move,
    };
    const winnerId = resolveRpsWinner(p1Reveal.move, p2Reveal.move);
    if (winnerId === null) {
      next.history.push({
        round: next.round,
        kind: 'rps_tie',
        moves,
      });
      next.round += 1;
      next.commits = { P1: null, P2: null };
      next.reveals = { P1: null, P2: null };
      next.pendingActionPlayer = null;
      next.phase = 'rps_commit';
    } else {
      next.history.push({
        round: next.round,
        kind: 'rps_win',
        actor: winnerId,
        moves,
      });
      next.pendingActionPlayer = winnerId;
      next.phase = 'action';
    }
  }

  return next;
}

export function forfeitRpsRound(
  state: GameState,
  input: { playerId: PlayerId; round: number },
): GameState {
  const { playerId, round } = input;
  if (state.status === 'finished' || state.phase !== 'rps_commit') {
    throw new GameRuleError('Cannot forfeit RPS outside rps_commit phase', 'INVALID_PHASE');
  }
  if (!isPlayerId(playerId)) {
    throw new GameRuleError('Invalid playerId', 'INVALID_PLAYER');
  }
  if (round !== state.round) {
    throw new GameRuleError(`Forfeit round ${round} does not match current round ${state.round}`, 'WRONG_ROUND');
  }
  if (state.commits[playerId] !== null) {
    throw new GameRuleError(`Player ${playerId} has already committed for round ${round}`, 'DUPLICATE_COMMIT');
  }

  const winnerId: PlayerId = playerId === 'P1' ? 'P2' : 'P1';
  if (state.commits[winnerId] === null) {
    throw new GameRuleError('Cannot forfeit RPS before the opponent has committed', 'OPPONENT_NOT_COMMITTED');
  }

  const next = cloneGameState(state);
  next.commits = { P1: null, P2: null };
  next.reveals = { P1: null, P2: null };
  next.pendingActionPlayer = winnerId;
  next.phase = 'action';
  next.history.push({
    round: next.round,
    kind: 'rps_forfeit',
    actor: playerId,
  });
  return next;
}

export async function applyGameOp(state: GameState, op: GameOp): Promise<GameState> {
  if (op.type === 'rps_commit') {
    return submitRpsCommit(state, {
      playerId: op.playerId,
      round: op.round,
      commitHash: op.commitHash,
    });
  }
  if (op.type === 'rps_reveal') {
    return submitRpsReveal(state, {
      playerId: op.playerId,
      round: op.round,
      move: op.move,
      nonce: op.nonce,
    });
  }
  if (op.type === 'rps_forfeit') {
    return forfeitRpsRound(state, {
      playerId: op.playerId,
      round: op.round,
    });
  }
  if (op.type === 'action') {
    return applyPlayerAction(state, op.playerId, op.action);
  }
  throw new GameRuleError('Unknown game operation', 'INVALID_OP');
}
