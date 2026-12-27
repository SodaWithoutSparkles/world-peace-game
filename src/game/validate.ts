import {
  VALID_HISTORY_KINDS,
  VALID_PHASES,
  isObjectType,
  isPlainObject,
  isPlayerId,
  isRpsMove,
  isValidCommitHash,
  isValidRevealEntry,
  resolveRpsWinner,
} from './guards.ts';
import {
  MAX_OBJECTS_PER_PLAYER,
  type GameHistoryEvent,
  type GameState,
  type PlayerId,
  type PlayerState,
} from './types.ts';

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
