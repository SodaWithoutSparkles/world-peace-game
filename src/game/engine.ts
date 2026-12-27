import { computeCommitHash } from './crypto.ts';
import {
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  CommitTamperError,
  GameRuleError,
  MAX_OBJECTS_PER_PLAYER,
  type BattleObject,
  type CastleState,
  type GameHistoryEvent,
  type GameOp,
  type GameState,
  type ObjectType,
  type PlayerAction,
  type PlayerId,
  type PlayerState,
  type RpsMove,
  type RpsRevealEntry,
} from './types.ts';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const VALID_OBJECT_TYPES: ReadonlySet<string> = new Set(['gun', 'shield', 'wall', 'bomb']);
const VALID_MOVES: ReadonlySet<string> = new Set(['rock', 'paper', 'scissors']);
const VALID_PHASES: ReadonlySet<string> = new Set(['rps_commit', 'rps_reveal', 'action', 'finished']);
const VALID_HISTORY_KINDS: ReadonlySet<string> = new Set([
  'rps_tie',
  'rps_win',
  'rps_forfeit',
  'build_castle',
  'place_object',
  'upgrade_object',
  'attack',
  'match_win',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlayerId(value: unknown): value is PlayerId {
  return value === 'P1' || value === 'P2';
}

function isRpsMove(value: unknown): value is RpsMove {
  return typeof value === 'string' && VALID_MOVES.has(value);
}

function isObjectType(value: unknown): value is ObjectType {
  return typeof value === 'string' && VALID_OBJECT_TYPES.has(value);
}

function isValidCommitHash(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function isValidRevealEntry(value: unknown): value is RpsRevealEntry {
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

function cloneGameState(state: GameState): GameState {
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

function applyCastleDamage(castle: CastleState, damage: number): void {
  if (castle.charsBuilt === 0) {
    castle.hp = 0;
    castle.destroyed = true;
    return;
  }
  castle.hp = Math.max(0, castle.hp - damage);
  if (castle.hp === 0) {
    castle.destroyed = true;
  }
}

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

export function applyPlayerAction(
  state: GameState,
  playerId: PlayerId,
  action: PlayerAction,
): GameState {
  if (state.status === 'finished' || state.phase !== 'action') {
    throw new GameRuleError('Cannot apply player action outside action phase', 'INVALID_PHASE');
  }
  if (!isPlayerId(playerId)) {
    throw new GameRuleError('Invalid playerId', 'INVALID_PLAYER');
  }
  if (state.pendingActionPlayer !== playerId) {
    throw new GameRuleError(`It is ${state.pendingActionPlayer}'s action turn, not ${playerId}`, 'OUT_OF_TURN');
  }

  const next = cloneGameState(state);
  const player = next.players[playerId];
  const opponentId: PlayerId = playerId === 'P1' ? 'P2' : 'P1';
  const opponent = next.players[opponentId];

  if (player.castle.charsBuilt < 4) {
    if (action.type !== 'build_castle') {
      throw new CastleIncompleteError();
    }
    player.castle.charsBuilt = (player.castle.charsBuilt + 1) as 0 | 1 | 2 | 3 | 4;
    player.castle.hp += 1;
    next.history.push({
      round: next.round,
      kind: 'build_castle',
      actor: playerId,
    });
  } else {
    if (action.type === 'build_castle') {
      throw new CastleAlreadyCompleteError();
    }

    if (action.type === 'place_object') {
      if (!isObjectType(action.objectType)) {
        throw new GameRuleError('Invalid objectType', 'INVALID_OBJECT_TYPE');
      }
      if (!Number.isInteger(action.slot) || action.slot < 0 || action.slot >= MAX_OBJECTS_PER_PLAYER) {
        throw new GameRuleError(`Slot must be an integer in 0..${MAX_OBJECTS_PER_PLAYER - 1}`, 'INVALID_SLOT');
      }
      if (typeof action.seed !== 'number' || !Number.isFinite(action.seed)) {
        throw new GameRuleError('Seed must be a finite number', 'INVALID_SEED');
      }
      if (player.objects.length >= MAX_OBJECTS_PER_PLAYER) {
        throw new GameRuleError('Maximum active objects reached', 'MAX_OBJECTS_REACHED');
      }
      if (player.objects.some((obj) => obj.slot === action.slot)) {
        throw new GameRuleError(`Slot ${action.slot} is already occupied`, 'SLOT_OCCUPIED');
      }

      const id = 'obj-r' + next.round + '-' + playerId + '-s' + action.slot;
      const isDefensive = action.objectType === 'wall' || action.objectType === 'shield';
      player.objects.push({
        id,
        slot: action.slot,
        seed: action.seed,
        type: action.objectType,
        level: 1,
        hp: isDefensive ? 2 : null,
        maxHp: isDefensive ? 2 : null,
      });
      next.history.push({
        round: next.round,
        kind: 'place_object',
        actor: playerId,
        objectType: action.objectType,
      });
    } else if (action.type === 'upgrade_object') {
      const targetObj = player.objects.find((obj) => obj.id === action.objectId);
      if (!targetObj) {
        throw new GameRuleError('Object not found for upgrade', 'OBJECT_NOT_FOUND');
      }
      if (targetObj.level >= 3) {
        throw new GameRuleError('Object is already at maximum level 3', 'MAX_LEVEL_REACHED');
      }
      const nextLevel = (targetObj.level + 1) as 1 | 2 | 3;
      targetObj.level = nextLevel;
      if (targetObj.type === 'wall') {
        targetObj.maxHp = nextLevel + 1;
        targetObj.hp = (targetObj.hp ?? 0) + 1;
      } else if (targetObj.type === 'shield') {
        targetObj.maxHp = nextLevel * 2;
        targetObj.hp = (targetObj.hp ?? 0) + 2;
      }
      next.history.push({
        round: next.round,
        kind: 'upgrade_object',
        actor: playerId,
        objectType: targetObj.type,
      });
    } else if (action.type === 'attack') {
      const attacker = player.objects.find((obj) => obj.id === action.attackerObjectId);
      if (!attacker) {
        throw new GameRuleError('Attacker object not found', 'OBJECT_NOT_FOUND');
      }
      if (attacker.type !== 'gun' && attacker.type !== 'bomb') {
        throw new GameRuleError('Only gun or bomb can attack', 'INVALID_ATTACKER');
      }

      const damage = attacker.type === 'gun' ? attacker.level : attacker.level + 1;
      const activeDefenses = opponent.objects.filter(
        (obj) => (obj.type === 'wall' || obj.type === 'shield') && obj.hp !== null && obj.hp > 0,
      );

      let historyTarget: ObjectType | 'castle' = 'castle';

      if (activeDefenses.length > 0) {
        let primaryTarget: BattleObject | undefined;
        if (action.targetObjectId !== undefined) {
          primaryTarget = activeDefenses.find((obj) => obj.id === action.targetObjectId);
          if (!primaryTarget) {
            throw new GameRuleError(
              'Must target an active opponent defense while defenses exist',
              'INVALID_TARGET',
            );
          }
        } else {
          primaryTarget = activeDefenses[0];
        }

        historyTarget = primaryTarget.type;

        if (attacker.type === 'gun') {
          const updatedHp = (primaryTarget.hp ?? 0) - damage;
          primaryTarget.hp = updatedHp;
          if (updatedHp <= 0) {
            opponent.objects = opponent.objects.filter((obj) => obj.id !== primaryTarget.id);
          }
        } else {
          let remaining = damage;
          const orderedTargets = [
            primaryTarget,
            ...activeDefenses.filter((obj) => obj.id !== primaryTarget.id),
          ];
          for (let i = 0; i < orderedTargets.length; i += 1) {
            if (remaining <= 0) {
              break;
            }
            const def = orderedTargets[i];
            const currentHp = def.hp ?? 0;
            const dealt = Math.min(currentHp, remaining);
            def.hp = currentHp - dealt;
            remaining -= dealt;
            if (def.hp <= 0) {
              opponent.objects = opponent.objects.filter((obj) => obj.id !== def.id);
            }
          }
          if (remaining > 0) {
            applyCastleDamage(opponent.castle, remaining);
          }
        }
      } else {
        if (action.targetObjectId !== undefined && action.targetObjectId !== 'castle') {
          throw new GameRuleError('Invalid attack target when no defenses exist', 'INVALID_TARGET');
        }
        historyTarget = 'castle';
        applyCastleDamage(opponent.castle, damage);
      }

      if (attacker.type === 'bomb') {
        player.objects = player.objects.filter((obj) => obj.id !== attacker.id);
      }

      next.history.push({
        round: next.round,
        kind: 'attack',
        actor: playerId,
        objectType: attacker.type,
        target: historyTarget,
        damage,
      });
    } else {
      throw new GameRuleError('Unknown player action', 'INVALID_ACTION');
    }
  }

  next.actionCount += 1;

  if (opponent.castle.destroyed) {
    next.status = 'finished';
    next.phase = 'finished';
    next.winner = playerId;
    next.pendingActionPlayer = null;
    next.history.push({
      round: next.round,
      kind: 'match_win',
      actor: playerId,
    });
  } else {
    next.round += 1;
    next.phase = 'rps_commit';
    next.pendingActionPlayer = null;
    next.commits = { P1: null, P2: null };
    next.reveals = { P1: null, P2: null };
  }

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

function validatePlayerState(raw: unknown): raw is PlayerState {
  if (!isPlainObject(raw)) {
    return false;
  }
  if (!isPlainObject(raw.castle) || !Array.isArray(raw.objects)) {
    return false;
  }

  const castle = raw.castle;
  if (
    typeof castle.charsBuilt !== 'number' ||
    !Number.isInteger(castle.charsBuilt) ||
    castle.charsBuilt < 0 ||
    castle.charsBuilt > 4
  ) {
    return false;
  }
  if (
    typeof castle.hp !== 'number' ||
    !Number.isInteger(castle.hp) ||
    castle.hp < 0 ||
    castle.hp > castle.charsBuilt
  ) {
    return false;
  }
  if (typeof castle.destroyed !== 'boolean') {
    return false;
  }
  if (castle.destroyed && castle.hp !== 0) {
    return false;
  }
  if (castle.charsBuilt > 0 && castle.hp === 0 && !castle.destroyed) {
    return false;
  }

  if (raw.objects.length > MAX_OBJECTS_PER_PLAYER) {
    return false;
  }
  if (castle.charsBuilt < 4 && raw.objects.length > 0) {
    return false;
  }

  const seenIds = new Set<string>();
  const seenSlots = new Set<number>();

  for (let i = 0; i < raw.objects.length; i += 1) {
    const obj = raw.objects[i];
    if (!isPlainObject(obj)) {
      return false;
    }
    if (typeof obj.id !== 'string' || obj.id.length === 0 || seenIds.has(obj.id)) {
      return false;
    }
    seenIds.add(obj.id);

    if (
      typeof obj.slot !== 'number' ||
      !Number.isInteger(obj.slot) ||
      obj.slot < 0 ||
      obj.slot >= MAX_OBJECTS_PER_PLAYER ||
      seenSlots.has(obj.slot)
    ) {
      return false;
    }
    seenSlots.add(obj.slot);

    if (typeof obj.seed !== 'number' || !Number.isFinite(obj.seed)) {
      return false;
    }
    if (!isObjectType(obj.type)) {
      return false;
    }
    if (obj.level !== 1 && obj.level !== 2 && obj.level !== 3) {
      return false;
    }

    if (obj.type === 'gun' || obj.type === 'bomb') {
      if (obj.hp !== null || obj.maxHp !== null) {
        return false;
      }
    } else {
      const expectedMaxHp = obj.type === 'wall' ? obj.level + 1 : obj.level * 2;
      if (obj.maxHp !== expectedMaxHp) {
        return false;
      }
      if (
        typeof obj.hp !== 'number' ||
        !Number.isInteger(obj.hp) ||
        obj.hp <= 0 ||
        obj.hp > expectedMaxHp
      ) {
        return false;
      }
    }
  }

  return true;
}

function validateHistoryEvent(raw: unknown): raw is GameHistoryEvent {
  if (!isPlainObject(raw)) {
    return false;
  }
  if (typeof raw.round !== 'number' || !Number.isInteger(raw.round) || raw.round < 1) {
    return false;
  }
  if (typeof raw.kind !== 'string' || !VALID_HISTORY_KINDS.has(raw.kind)) {
    return false;
  }
  if (raw.actor !== undefined && !isPlayerId(raw.actor)) {
    return false;
  }
  if (raw.objectType !== undefined && !isObjectType(raw.objectType)) {
    return false;
  }
  if (raw.target !== undefined && raw.target !== 'castle' && !isObjectType(raw.target)) {
    return false;
  }
  if (raw.damage !== undefined && (typeof raw.damage !== 'number' || !Number.isFinite(raw.damage) || raw.damage < 0)) {
    return false;
  }
  if (raw.moves !== undefined) {
    if (!isPlainObject(raw.moves) || !isRpsMove(raw.moves.P1) || !isRpsMove(raw.moves.P2)) {
      return false;
    }
  }
  return true;
}

export function validateGameState(state: unknown): state is GameState {
  if (!isPlainObject(state)) {
    return false;
  }
  if (typeof state.roomId !== 'string' || state.roomId.trim().length === 0) {
    return false;
  }
  if (typeof state.round !== 'number' || !Number.isInteger(state.round) || state.round < 1) {
    return false;
  }
  if (typeof state.actionCount !== 'number' || !Number.isInteger(state.actionCount) || state.actionCount < 0) {
    return false;
  }
  if (typeof state.phase !== 'string' || !VALID_PHASES.has(state.phase)) {
    return false;
  }
  if (state.status !== 'playing' && state.status !== 'finished') {
    return false;
  }

  if (state.status === 'finished') {
    if (state.phase !== 'finished' || !isPlayerId(state.winner) || state.pendingActionPlayer !== null) {
      return false;
    }
  } else {
    if (state.phase === 'finished' || state.winner !== null) {
      return false;
    }
    if (state.phase === 'action') {
      if (!isPlayerId(state.pendingActionPlayer)) {
        return false;
      }
    } else if (state.pendingActionPlayer !== null) {
      return false;
    }
  }

  if (!isPlainObject(state.commits) || !isPlainObject(state.reveals)) {
    return false;
  }
  const p1Commit = state.commits.P1;
  const p2Commit = state.commits.P2;
  if ((p1Commit !== null && !isValidCommitHash(p1Commit)) || (p2Commit !== null && !isValidCommitHash(p2Commit))) {
    return false;
  }

  const p1Reveal = state.reveals.P1;
  const p2Reveal = state.reveals.P2;
  if (p1Reveal !== null && (!isValidRevealEntry(p1Reveal) || !isValidCommitHash(p1Commit))) {
    return false;
  }
  if (p2Reveal !== null && (!isValidRevealEntry(p2Reveal) || !isValidCommitHash(p2Commit))) {
    return false;
  }

  if (state.phase === 'rps_commit') {
    if ((p1Commit !== null && p2Commit !== null) || p1Reveal !== null || p2Reveal !== null) {
      return false;
    }
  } else if (state.phase === 'rps_reveal') {
    if (!isValidCommitHash(p1Commit) || !isValidCommitHash(p2Commit)) {
      return false;
    }
    if (p1Reveal !== null && p2Reveal !== null) {
      return false;
    }
  } else if (state.phase === 'action') {
    const hasFullRps =
      isValidCommitHash(p1Commit) &&
      isValidCommitHash(p2Commit) &&
      isValidRevealEntry(p1Reveal) &&
      isValidRevealEntry(p2Reveal);
    if (hasFullRps) {
      const rpsWinner = resolveRpsWinner(p1Reveal.move, p2Reveal.move);
      if (rpsWinner === null || state.pendingActionPlayer !== rpsWinner) {
        return false;
      }
    } else {
      const last = Array.isArray(state.history) ? state.history.at(-1) : undefined;
      const loser: PlayerId = state.pendingActionPlayer === 'P1' ? 'P2' : 'P1';
      if (
        p1Commit !== null ||
        p2Commit !== null ||
        p1Reveal !== null ||
        p2Reveal !== null ||
        !isPlainObject(last) ||
        last.round !== state.round ||
        last.kind !== 'rps_forfeit' ||
        last.actor !== loser
      ) {
        return false;
      }
    }
  }

  if (!isPlainObject(state.players)) {
    return false;
  }
  const p1State = state.players.P1;
  const p2State = state.players.P2;
  if (!validatePlayerState(p1State) || !validatePlayerState(p2State)) {
    return false;
  }

  const playersById: Record<PlayerId, PlayerState> = { P1: p1State, P2: p2State };
  const p1Destroyed = p1State.castle.destroyed;
  const p2Destroyed = p2State.castle.destroyed;
  if (p1Destroyed && p2Destroyed) {
    return false;
  }
  if (state.status === 'finished') {
    const winnerId = state.winner as PlayerId;
    const loserId: PlayerId = winnerId === 'P1' ? 'P2' : 'P1';
    if (!playersById[loserId].castle.destroyed || playersById[winnerId].castle.destroyed) {
      return false;
    }
  } else if (p1Destroyed || p2Destroyed) {
    return false;
  }

  if (!Array.isArray(state.history)) {
    return false;
  }
  for (let i = 0; i < state.history.length; i += 1) {
    if (!validateHistoryEvent(state.history[i])) {
      return false;
    }
  }

  return true;
}
