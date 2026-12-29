import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeCommitHash,
  generateNonce,
  sha256Hex,
  verifyCommitHash,
} from '../src/game/crypto.ts';
import {
  applyGameOp,
  applyPlayerAction,
  createInitialGameState,
  forfeitRpsRound,
  resolveRpsWinner,
  submitRpsCommit,
  submitRpsReveal,
  validateGameState,
} from '../src/game/engine.ts';
import { canonicalizeJson, computeStateHash } from '../src/game/hash.ts';
import {
  CASTLE_CHARS,
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  CommitTamperError,
  GameRuleError,
  MAX_OBJECTS_PER_PLAYER,
  type GameHistoryEvent,
  type GameState,
  type ObjectType,
  type PlayerId,
  type RpsMove,
} from '../src/game/types.ts';
import {
  DEFAULT_LOCALE,
  formatHistoryEvent,
  getLocaleLabel,
  getMessages,
  getUiCopy,
  isLocale,
  loadStoredLocale,
  saveStoredLocale,
  SUPPORTED_LOCALES,
  type Locale,
  type StorageLike,
} from '../src/i18n/messages.ts';
import { getHelp } from '../src/i18n/help.ts';
import { JOIN_TIMEOUT_MS, syncSessionTimers, type TimerSessionState } from '../src/ui/timers.ts';
import { createRoomSession } from '../src/ui/session.ts';
import { renderDebugContent, renderPublicBoard } from '../src/ui/panels.ts';
import { renderConnecting, renderMatch, type Selection } from '../src/ui/views.ts';
import {
  attackFxDurationMs,
  buildAttackFx,
  renderAttackFx,
} from '../src/svg/attackFx.ts';
import {
  renderBattlefieldSvg,
  renderLogoSvg,
  renderObjectSvg,
  type SpriteShape,
} from '../src/svg/sprites.ts';
import {
  buildInviteUrl,
  generateInviteQrSvg,
  generateRoomId,
  generateRoomSecret,
  parseInviteParams,
} from '../src/net/invite.ts';
import { NetworkManager } from '../src/net/manager.ts';
import { PublicLobbyPublisher } from '../src/net/lobbyPublisher.ts';
import type { MqttClient } from 'mqtt';
import {
  decryptRoomMessage,
  encryptRoomMessage,
  mqttTopicForRoom,
} from '../src/net/roomCrypto.ts';
import {
  createLobbyHostIdentity,
  generateShortCode,
  LOBBY_HEARTBEAT_TTL_MS,
  LOBBY_MAX_PAYLOAD_BYTES,
  LOBBY_MAX_UPDATES_PER_WINDOW,
  LobbyDirectory,
  lobbyTopicForRoom,
  SHORT_CODE_RE,
  signLobbyClosedMessage,
  signLobbyOpenMessage,
  verifyLobbyMessage,
} from '../src/net/publicLobby.ts';
import { generateClientId, SyncController } from '../src/net/sync.ts';
import { resolveMqttBrokers } from '../src/net/mqttTransport.ts';
import {
  DEFAULT_MQTT_BROKERS,
  selectPinnedBrokerIndex,
  type TransportAdapter,
  type TransportKind,
  type TransportStatus,
  type WireMessage,
} from '../src/net/types.ts';

// ---------------------------------------------------------------------------
// Test harness & shared helpers
// ---------------------------------------------------------------------------

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];

function test(name: string, fn: () => Promise<void> | void): void {
  tests.push({ name, fn });
}

function getWinningMoves(winner: PlayerId): { P1: RpsMove; P2: RpsMove } {
  return winner === 'P1'
    ? { P1: 'paper', P2: 'rock' }
    : { P1: 'rock', P2: 'paper' };
}

async function playRpsRound(
  state: GameState,
  p1Move: RpsMove,
  p2Move: RpsMove,
): Promise<GameState> {
  const round = state.round;
  const p1Nonce = generateNonce(16);
  const p2Nonce = generateNonce(16);
  const p1Hash = await computeCommitHash(state.roomId, round, 'P1', p1Move, p1Nonce);
  const p2Hash = await computeCommitHash(state.roomId, round, 'P2', p2Move, p2Nonce);

  let next = submitRpsCommit(state, { playerId: 'P1', round, commitHash: p1Hash });
  assert.equal(next.phase, 'rps_commit');
  next = submitRpsCommit(next, { playerId: 'P2', round, commitHash: p2Hash });
  assert.equal(next.phase, 'rps_reveal');

  next = await submitRpsReveal(next, { playerId: 'P1', round, move: p1Move, nonce: p1Nonce });
  assert.equal(next.phase, 'rps_reveal');
  next = await submitRpsReveal(next, { playerId: 'P2', round, move: p2Move, nonce: p2Nonce });
  return next;
}

async function winRoundAndAct(
  state: GameState,
  winner: PlayerId,
  action: Parameters<typeof applyPlayerAction>[2],
): Promise<GameState> {
  const moves = getWinningMoves(winner);
  const afterRps = await playRpsRound(state, moves.P1, moves.P2);
  assert.equal(afterRps.phase, 'action');
  assert.equal(afterRps.pendingActionPlayer, winner);
  const afterAction = applyPlayerAction(afterRps, winner, action);
  assert.equal(validateGameState(afterAction), true);
  return afterAction;
}

async function buildCompleteCastle(state: GameState, playerId: PlayerId): Promise<GameState> {
  let current = state;
  for (let step = 1; step <= 4; step += 1) {
    current = await winRoundAndAct(current, playerId, { type: 'build_castle' });
    assert.equal(current.players[playerId].castle.charsBuilt, step);
    assert.equal(current.players[playerId].castle.hp, step);
  }
  return current;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      out.push(fullPath);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. M1: Castle Gating (天→下→太→平), Object Placement/Upgrades, Combat & Win
// ---------------------------------------------------------------------------

test('castle progression 天→下→太→平 gates object placement, upgrades, and attacks', async () => {
  assert.deepEqual(CASTLE_CHARS, ['天', '下', '太', '平']);

  let state = createInitialGameState('room-gating');
  assert.equal(state.round, 1);
  assert.equal(state.actionCount, 0);
  assert.equal(state.phase, 'rps_commit');
  assert.equal(state.status, 'playing');
  assert.equal(state.winner, null);
  assert.equal(validateGameState(state), true);

  for (let i = 0; i < 4; i += 1) {
    const afterRps = await playRpsRound(state, 'rock', 'scissors');
    assert.equal(afterRps.phase, 'action');
    assert.equal(afterRps.pendingActionPlayer, 'P1');

    // Before 4 characters are built, placing, upgrading, or attacking must fail
    assert.throws(
      () => applyPlayerAction(afterRps, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 11 }),
      CastleIncompleteError,
    );
    assert.throws(
      () => applyPlayerAction(afterRps, 'P1', { type: 'upgrade_object', objectId: 'nonexistent' }),
      CastleIncompleteError,
    );
    assert.throws(
      () => applyPlayerAction(afterRps, 'P1', { type: 'attack', attackerObjectId: 'nonexistent' }),
      CastleIncompleteError,
    );

    // Out-of-turn player cannot act
    assert.throws(
      () => applyPlayerAction(afterRps, 'P2', { type: 'build_castle' }),
      (err: unknown) => err instanceof GameRuleError && err.code === 'OUT_OF_TURN',
    );

    state = applyPlayerAction(afterRps, 'P1', { type: 'build_castle' });
    assert.equal(state.players.P1.castle.charsBuilt, i + 1);
    assert.equal(state.players.P1.castle.hp, i + 1);
    assert.equal(state.phase, 'rps_commit');
    assert.equal(validateGameState(state), true);
  }

  // Once 4 characters are complete, build_castle is rejected
  const readyRound = await playRpsRound(state, 'paper', 'rock');
  assert.throws(
    () => applyPlayerAction(readyRound, 'P1', { type: 'build_castle' }),
    CastleAlreadyCompleteError,
  );

  // Now placing an object succeeds
  const afterPlace = applyPlayerAction(readyRound, 'P1', {
    type: 'place_object',
    objectType: 'gun',
    slot: 0,
    seed: 101,
  });
  assert.equal(afterPlace.players.P1.objects.length, 1);
  assert.equal(afterPlace.players.P1.objects[0].id, `obj-r${readyRound.round}-P1-s0`);
  assert.equal(afterPlace.players.P1.objects[0].level, 1);
  assert.equal(afterPlace.players.P1.objects[0].hp, null);
  assert.equal(validateGameState(afterPlace), true);
});

test('object placement slots, limits, and upgrades for wall, shield, gun, bomb', async () => {
  let state = createInitialGameState('room-objects');
  state = await buildCompleteCastle(state, 'P1');

  const specs: ReadonlyArray<{
    type: ObjectType;
    slot: number;
    expectedMaxHp: readonly [number | null, number | null, number | null];
  }> = [
    { type: 'wall', slot: 0, expectedMaxHp: [2, 3, 4] },
    { type: 'shield', slot: 1, expectedMaxHp: [2, 4, 6] },
    { type: 'gun', slot: 2, expectedMaxHp: [null, null, null] },
    { type: 'bomb', slot: 3, expectedMaxHp: [null, null, null] },
  ];

  for (const spec of specs) {
    state = await winRoundAndAct(state, 'P1', {
      type: 'place_object',
      objectType: spec.type,
      slot: spec.slot,
      seed: 200 + spec.slot,
    });
    const placed = state.players.P1.objects.find((o) => o.slot === spec.slot);
    if (!placed) {
      assert.fail(`Expected placed object in slot ${spec.slot}`);
    }
    const placedId = placed.id;
    assert.equal(placed.level, 1);
    assert.equal(placed.maxHp, spec.expectedMaxHp[0]);
    assert.equal(placed.hp, spec.expectedMaxHp[0]);

    for (let nextLvl = 2; nextLvl <= 3; nextLvl += 1) {
      state = await winRoundAndAct(state, 'P1', {
        type: 'upgrade_object',
        objectId: placedId,
      });
      const upgraded = state.players.P1.objects.find((o) => o.id === placedId);
      if (!upgraded) {
        assert.fail(`Expected upgraded object ${placedId}`);
      }
      assert.equal(upgraded.level, nextLvl);
      assert.equal(upgraded.maxHp, spec.expectedMaxHp[nextLvl - 1]);
      assert.equal(upgraded.hp, spec.expectedMaxHp[nextLvl - 1]);
    }
  }

  const maxLvlRps = await playRpsRound(state, 'scissors', 'paper');
  for (const obj of maxLvlRps.players.P1.objects) {
    assert.throws(
      () => applyPlayerAction(maxLvlRps, 'P1', { type: 'upgrade_object', objectId: obj.id }),
      (err: unknown) => err instanceof GameRuleError && err.code === 'MAX_LEVEL_REACHED',
    );
  }

  // Test slot validation, duplicate slot, and 6-object cap cleanly on fresh state
  let capState = await buildCompleteCastle(createInitialGameState('room-cap'), 'P1');
  const invalidSlotRps = await playRpsRound(capState, 'rock', 'scissors');
  assert.throws(
    () => applyPlayerAction(invalidSlotRps, 'P1', { type: 'place_object', objectType: 'wall', slot: -1, seed: 1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_SLOT',
  );
  assert.throws(
    () => applyPlayerAction(invalidSlotRps, 'P1', { type: 'place_object', objectType: 'wall', slot: 6, seed: 1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_SLOT',
  );
  capState = applyPlayerAction(invalidSlotRps, 'P1', {
    type: 'place_object',
    objectType: 'wall',
    slot: 0,
    seed: 10,
  });

  const dupSlotRps = await playRpsRound(capState, 'rock', 'scissors');
  assert.throws(
    () => applyPlayerAction(dupSlotRps, 'P1', { type: 'place_object', objectType: 'shield', slot: 0, seed: 11 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'SLOT_OCCUPIED',
  );
  capState = applyPlayerAction(dupSlotRps, 'P1', {
    type: 'place_object',
    objectType: 'shield',
    slot: 1,
    seed: 11,
  });

  for (let slot = 2; slot < MAX_OBJECTS_PER_PLAYER; slot += 1) {
    const type: ObjectType = slot % 2 === 0 ? 'gun' : 'bomb';
    capState = await winRoundAndAct(capState, 'P1', {
      type: 'place_object',
      objectType: type,
      slot,
      seed: 10 + slot,
    });
  }
  assert.equal(capState.players.P1.objects.length, MAX_OBJECTS_PER_PLAYER);

  const fullRps = await playRpsRound(capState, 'paper', 'rock');
  assert.throws(
    () => applyPlayerAction(fullRps, 'P1', { type: 'place_object', objectType: 'wall', slot: 0, seed: 99 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'MAX_OBJECTS_REACHED',
  );
});

test('wall and shield upgrade HP progression across all 3 levels', async () => {
  let state = await buildCompleteCastle(createInitialGameState('room-def-upgrades'), 'P1');

  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'wall', slot: 0, seed: 1 });
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'shield', slot: 1, seed: 2 });

  const wallId = state.players.P1.objects[0].id;
  const shieldId = state.players.P1.objects[1].id;

  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: wallId });
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: wallId });
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: shieldId });
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: shieldId });

  const wall = state.players.P1.objects.find((o) => o.id === wallId)!;
  const shield = state.players.P1.objects.find((o) => o.id === shieldId)!;
  assert.equal(wall.level, 3);
  assert.equal(wall.hp, 4);
  assert.equal(wall.maxHp, 4);
  assert.equal(shield.level, 3);
  assert.equal(shield.hp, 6);
  assert.equal(shield.maxHp, 6);
});

test('defense-first targeting, bomb carryover + consumption, and match victory', async () => {
  let state = createInitialGameState('room-combat');
  state = await buildCompleteCastle(state, 'P1');
  state = await buildCompleteCastle(state, 'P2');

  // P1 places gun (Lv1 -> upgraded Lv2 = 2 dmg) and two bombs (Lv2 = 3 dmg, Lv3 = 4 dmg)
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 31 });
  const gunId = state.players.P1.objects[0].id;
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: gunId });

  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'bomb', slot: 1, seed: 32 });
  const bomb1Id = state.players.P1.objects.find((o) => o.slot === 1)!.id;
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: bomb1Id }); // Lv2 -> 3 dmg

  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'bomb', slot: 2, seed: 33 });
  const bomb2Id = state.players.P1.objects.find((o) => o.slot === 2)!.id;
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: bomb2Id });
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: bomb2Id }); // Lv3 -> 4 dmg

  // P2 places wall (2 HP) and shield (2 HP)
  state = await winRoundAndAct(state, 'P2', { type: 'place_object', objectType: 'wall', slot: 0, seed: 41 });
  const p2WallId = state.players.P2.objects[0].id;
  state = await winRoundAndAct(state, 'P2', { type: 'place_object', objectType: 'shield', slot: 1, seed: 42 });
  const p2ShieldId = state.players.P2.objects.find((o) => o.slot === 1)!.id;

  // Cannot bypass active defenses to attack castle directly
  const attackWhileDefended = await playRpsRound(state, 'paper', 'rock');
  assert.throws(
    () => applyPlayerAction(attackWhileDefended, 'P1', { type: 'attack', attackerObjectId: gunId, targetObjectId: 'castle' }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_TARGET',
  );
  // Cannot attack with defensive object
  assert.throws(
    () => applyPlayerAction(attackWhileDefended, 'P1', { type: 'attack', attackerObjectId: 'missing' }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'OBJECT_NOT_FOUND',
  );

  // Bomb 1 (3 dmg) targets P2 wall (2 HP) -> destroys wall, carries 1 dmg over to shield (2 -> 1 HP), consumes bomb1
  state = applyPlayerAction(attackWhileDefended, 'P1', {
    type: 'attack',
    attackerObjectId: bomb1Id,
    targetObjectId: p2WallId,
  });
  assert.equal(state.players.P1.objects.some((o) => o.id === bomb1Id), false);
  assert.equal(state.players.P2.objects.some((o) => o.id === p2WallId), false);
  const remainingShield = state.players.P2.objects.find((o) => o.id === p2ShieldId)!;
  assert.equal(remainingShield.hp, 1);
  assert.equal(state.players.P2.castle.hp, 4);

  // Bomb 2 (4 dmg) targets P2 shield (1 HP) -> destroys shield, carries 3 dmg over to castle (4 -> 1 HP), consumes bomb2
  state = await winRoundAndAct(state, 'P1', {
    type: 'attack',
    attackerObjectId: bomb2Id,
    targetObjectId: p2ShieldId,
  });
  assert.equal(state.players.P1.objects.some((o) => o.id === bomb2Id), false);
  assert.equal(state.players.P2.objects.length, 0);
  assert.equal(state.players.P2.castle.hp, 1);
  assert.equal(state.players.P2.castle.destroyed, false);
  assert.equal(state.status, 'playing');

  // Gun (2 dmg) finishes P2 castle (1 -> 0 HP) and ends match
  state = await winRoundAndAct(state, 'P1', {
    type: 'attack',
    attackerObjectId: gunId,
    targetObjectId: 'castle',
  });
  assert.equal(state.players.P2.castle.hp, 0);
  assert.equal(state.players.P2.castle.destroyed, true);
  assert.equal(state.status, 'finished');
  assert.equal(state.phase, 'finished');
  assert.equal(state.winner, 'P1');
  assert.equal(state.pendingActionPlayer, null);
  assert.equal(state.history.at(-1)?.kind, 'match_win');
  assert.equal(state.history.at(-1)?.actor, 'P1');
  assert.equal(validateGameState(state), true);

  // No further commits or actions allowed after match finishes
  assert.throws(
    () => submitRpsCommit(state, { playerId: 'P1', round: state.round, commitHash: 'a'.repeat(64) }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_PHASE',
  );
  assert.throws(
    () => applyPlayerAction(state, 'P1', { type: 'attack', attackerObjectId: gunId }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_PHASE',
  );
});

test('direct hit destroys unbuilt (charsBuilt === 0) opponent castle immediately', async () => {
  let state = createInitialGameState('room-unbuilt-castle');
  state = await buildCompleteCastle(state, 'P1');
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 55 });
  const gunId = state.players.P1.objects[0].id;

  assert.equal(state.players.P2.castle.charsBuilt, 0);
  assert.equal(state.players.P2.castle.hp, 0);
  assert.equal(state.players.P2.castle.destroyed, false);

  state = await winRoundAndAct(state, 'P1', {
    type: 'attack',
    attackerObjectId: gunId,
  });

  assert.equal(state.players.P2.castle.destroyed, true);
  assert.equal(state.players.P2.castle.hp, 0);
  assert.equal(state.status, 'finished');
  assert.equal(state.phase, 'finished');
  assert.equal(state.winner, 'P1');
  assert.equal(validateGameState(state), true);
});

// ---------------------------------------------------------------------------
// 2. SHA-256 Commit-Reveal Integrity
// ---------------------------------------------------------------------------

test('SHA-256 commit-reveal: ties, decisive matchups, and tamper/out-of-turn rejections', async () => {
  // Matchup matrix
  assert.equal(resolveRpsWinner('rock', 'rock'), null);
  assert.equal(resolveRpsWinner('paper', 'rock'), 'P1');
  assert.equal(resolveRpsWinner('rock', 'scissors'), 'P1');
  assert.equal(resolveRpsWinner('scissors', 'paper'), 'P1');
  assert.equal(resolveRpsWinner('rock', 'paper'), 'P2');
  assert.equal(resolveRpsWinner('scissors', 'rock'), 'P2');
  assert.equal(resolveRpsWinner('paper', 'scissors'), 'P2');

  // Preimage contract
  const nonce1 = generateNonce(16);
  assert.match(nonce1, /^[0-9a-f]{32}$/);
  assert.throws(() => generateNonce(4), RangeError);

  const hash1 = await computeCommitHash('room-rps', 1, 'P1', 'rock', nonce1);
  assert.equal(hash1, await sha256Hex(`rps-v1|room-rps|1|P1|rock|${nonce1}`));
  assert.equal(await verifyCommitHash('room-rps', 1, 'P1', 'rock', nonce1, hash1), true);
  assert.equal(await verifyCommitHash('room-rps', 1, 'P1', 'paper', nonce1, hash1), false);
  assert.equal(await verifyCommitHash('room-rps', 1, 'P1', 'rock', nonce1, 'not-a-hash'), false);

  let state = createInitialGameState('room-rps');

  // Tie round advances round and resets commits/reveals
  state = await playRpsRound(state, 'scissors', 'scissors');
  assert.equal(state.round, 2);
  assert.equal(state.phase, 'rps_commit');
  assert.equal(state.pendingActionPlayer, null);
  assert.deepEqual(state.commits, { P1: null, P2: null });
  assert.deepEqual(state.reveals, { P1: null, P2: null });
  assert.equal(state.history.at(-1)?.kind, 'rps_tie');

  // Wrong-round commit & invalid commitHash rejected
  const n1 = generateNonce(16);
  const n2 = generateNonce(16);
  const c1 = await computeCommitHash('room-rps', 2, 'P1', 'paper', n1);
  const c2 = await computeCommitHash('room-rps', 2, 'P2', 'rock', n2);

  assert.throws(
    () => submitRpsCommit(state, { playerId: 'P1', round: 1, commitHash: c1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'WRONG_ROUND',
  );
  assert.throws(
    () => submitRpsCommit(state, { playerId: 'P1', round: 2, commitHash: 'ABC'.padEnd(64, '0') }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_COMMIT_HASH',
  );

  // Premature reveal before both commits arrive
  state = submitRpsCommit(state, { playerId: 'P1', round: 2, commitHash: c1 });
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 2, move: 'paper', nonce: n1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_PHASE',
  );

  // Duplicate commit rejected
  assert.throws(
    () => submitRpsCommit(state, { playerId: 'P1', round: 2, commitHash: c1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'DUPLICATE_COMMIT',
  );

  // Second commit enters rps_reveal
  state = submitRpsCommit(state, { playerId: 'P2', round: 2, commitHash: c2 });
  assert.equal(state.phase, 'rps_reveal');

  // Wrong-round reveal & short nonce rejected
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 1, move: 'paper', nonce: n1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'WRONG_ROUND',
  );
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 2, move: 'paper', nonce: 'short' }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_NONCE',
  );

  // Tampered move & tampered nonce must throw CommitTamperError and leave state unchanged
  const beforeTamperHash = await computeStateHash(state);
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 2, move: 'scissors', nonce: n1 }),
    CommitTamperError,
  );
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 2, move: 'paper', nonce: generateNonce(16) }),
    CommitTamperError,
  );
  assert.equal(await computeStateHash(state), beforeTamperHash);

  // Valid reveal for P1, then duplicate reveal rejected
  state = await applyGameOp(state, {
    type: 'rps_reveal',
    playerId: 'P1',
    round: 2,
    move: 'paper',
    nonce: n1,
  });
  await assert.rejects(
    submitRpsReveal(state, { playerId: 'P1', round: 2, move: 'paper', nonce: n1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'DUPLICATE_REVEAL',
  );

  // Valid reveal for P2 completes round with P1 winner
  state = await submitRpsReveal(state, { playerId: 'P2', round: 2, move: 'rock', nonce: n2 });
  assert.equal(state.phase, 'action');
  assert.equal(state.pendingActionPlayer, 'P1');
  assert.equal(validateGameState(state), true);
});

// ---------------------------------------------------------------------------
// 3. Procedural SVG & Zero Freehand Input
// ---------------------------------------------------------------------------

test('the match shows only the current move, with a two-row castle and legal board targets', async () => {
  const view = (state: GameState, selection: Selection = { mode: 'idle' }, role: PlayerId = 'P2') =>
    renderMatch({ state, selection, role, locale: 'zh-hant', portrait: true, wobble: 1,
      committing: false, canRetryReveal: false, offline: false });
  const initial = createInitialGameState('mobile');
  const opening = view(initial);
  assert.equal(opening.match(/data-action="rps-move"/g)?.length, 3);
  assert.ok(!/SHA-256|WebRTC|MQTT|build-castle|place-object|board-slot/.test(opening));
  const cells = [...opening.matchAll(/translate\((-?\d+) (-?\d+)\)" data-char="(.)"/g)];
  assert.equal(cells.length, 8);
  assert.equal(cells.slice(0, 4).map(c => c[3]).join(''), '天下太平');
  assert.equal(cells[0][1], cells[2][1]);
  assert.equal(cells[1][1], cells[3][1]);
  assert.equal(cells[0][2], cells[1][2]);
  assert.equal(cells[2][2], cells[3][2]);
  assert.ok(Number(cells[0][1]) < Number(cells[1][1]) && Number(cells[0][2]) < Number(cells[2][2]));

  const build = await playRpsRound(initial, 'rock', 'paper');
  assert.ok(view(build).includes('寫下「天」'));
  assert.ok(view(build).includes('data-action="board-castle"'));
  assert.ok(!/rps-move|place-object|upgrade-object/.test(view(build)));
  assert.ok(!view(build, { mode: 'idle' }, 'P1').includes('build-castle'));

  let state = await buildCompleteCastle(initial, 'P2');
  state = await buildCompleteCastle(state, 'P1');
  state = await winRoundAndAct(state, 'P2', { type: 'place_object', objectType: 'gun', slot: 3, seed: 32 });
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'wall', slot: 5, seed: 54 });
  state = await playRpsRound(state, 'rock', 'paper');
  const placing = view(state, { mode: 'place', shape: 'bomb' });
  assert.equal(placing.match(/data-action="board-slot"/g)?.length, 5);
  const attacking = view(state, { mode: 'target', attacker: state.players.P2.objects[0].id });
  assert.equal(attacking.match(/data-action="board-object"/g)?.length, 1);
  assert.ok(!attacking.includes('data-action="board-castle"'));
});

test('each language has separate rules and instructions for joining and playing', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const { rules, howTo } = getHelp(locale);
    assert.notEqual(getUiCopy(locale).howToPlay, getMessages(locale).rulesHeading);
    assert.ok(rules.some(([, text]) => text.includes('天下') && text.includes('太平')));
    assert.ok(howTo.some(([, text]) => text.includes(getMessages(locale).copyInvite)));
    assert.ok(howTo.some(([, text]) => text.includes(getUiCopy(locale).copyDebug)));
    assert.ok([...rules, ...howTo].every(([title, text]) => title && text));
  }
});

test('procedural SVG renders valid deterministic & seed-varying markup for all shapes and battlefield', async () => {
  const shapes: readonly SpriteShape[] = ['castle', 'gun', 'shield', 'wall', 'bomb', 'burst'];
  for (const shape of shapes) {
    const svgA1 = renderObjectSvg(shape, { seed: 42, variantOrLevel: 2 });
    const svgA2 = renderObjectSvg(shape, { seed: 42, variantOrLevel: 2 });
    const svgB = renderObjectSvg(shape, { seed: 99, variantOrLevel: 2 });

    assert.ok(svgA1.startsWith('<svg '), `${shape} should start with <svg`);
    assert.ok(svgA1.endsWith('</svg>'), `${shape} should end with </svg>`);
    assert.ok(svgA1.includes(`data-shape="${shape}"`), `${shape} should tag data-shape`);
    assert.ok(svgA1.includes('<path '), `${shape} should render SVG paths`);
    assert.equal(svgA1, svgA2, `${shape} should be deterministic for identical seed`);
    assert.notEqual(svgA1, svgB, `${shape} should vary across different seeds`);
  }

  // Unbuilt and destroyed castle variants render valid SVGs
  const unbuiltCastle = renderObjectSvg('castle', { seed: 7, charsBuilt: 0, destroyed: false });
  const destroyedZeroCastle = renderObjectSvg('castle', { seed: 7, charsBuilt: 0, destroyed: true });
  assert.ok(unbuiltCastle.startsWith('<svg ') && unbuiltCastle.endsWith('</svg>'));
  assert.ok(destroyedZeroCastle.startsWith('<svg ') && destroyedZeroCastle.endsWith('</svg>'));
  assert.notEqual(unbuiltCastle, destroyedZeroCastle);

  // Logo SVG
  const logo = renderLogoSvg();
  assert.ok(logo.startsWith('<svg ') && logo.endsWith('</svg>'));
  assert.ok(logo.includes('aria-label="天下太平"'));

  // Full battlefield SVG
  let state = createInitialGameState('room-svg');
  state = await buildCompleteCastle(state, 'P1');
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 123 });
  state = await winRoundAndAct(state, 'P2', { type: 'build_castle' });

  const board1 = renderBattlefieldSvg(state, { showSlotGuides: true, selectedPlayer: 'P1', selectedSlot: 1 });
  const board2 = renderBattlefieldSvg(state, { showSlotGuides: true, selectedPlayer: 'P1', selectedSlot: 1 });
  assert.equal(board1, board2);
  assert.ok(board1.includes('viewBox="0 0 1200 600"'));
  assert.ok(board1.includes('id="graph"'));
  assert.ok(board1.includes('#214ca1') && board1.includes('#ba352d'));
  assert.ok(board1.includes('data-player="P1"') && board1.includes('data-player="P2"'));

  // Different object seed produces distinct battlefield SVG
  const modified = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        objects: [{ ...state.players.P1.objects[0], seed: 456 }],
      },
    },
  };
  assert.notEqual(board1, renderBattlefieldSvg(modified, { showSlotGuides: true, selectedPlayer: 'P1', selectedSlot: 1 }));
});

test('static workspace scan confirms zero <canvas> or freehand drawing input', () => {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = resolve(thisDir, '..');
  const htmlPath = join(rootDir, 'index.html');
  const srcDir = join(rootDir, 'src');

  assert.equal(existsSync(htmlPath), true, 'index.html must exist');
  assert.equal(existsSync(srcDir), true, 'src/ must exist');

  const filesToScan = [
    htmlPath,
    ...walkFiles(srcDir).filter((file) => {
      const ext = extname(file).toLowerCase();
      return ext === '.ts' || ext === '.tsx' || ext === '.html' || ext === '.css';
    }),
  ];

  const forbiddenPatterns: ReadonlyArray<{ label: string; regex: RegExp }> = [
    { label: '<canvas> element', regex: /<canvas\b/i },
    { label: 'canvas 2d context', regex: /getContext\s*\(\s*['"]2d['"]/i },
    { label: 'dynamic canvas creation', regex: /createElement\s*\(\s*['"]canvas['"]/i },
    { label: 'freehand stroke capture', regex: /\b(onpointermove|ontouchmove)\b|addEventListener\s*\(\s*['"](pointermove|mousemove|touchmove)['"]/i },
  ];

  for (const filePath of filesToScan) {
    const content = readFileSync(filePath, 'utf8');
    for (const check of forbiddenPatterns) {
      assert.equal(
        check.regex.test(content),
        false,
        `Forbidden ${check.label} found in ${filePath}`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 4. i18n & Locale Independence
// ---------------------------------------------------------------------------

function collectStringLeaves(value: unknown, prefix = ''): Array<{ path: string; text: string }> {
  if (typeof value === 'string') {
    return [{ path: prefix, text: value }];
  }
  if (value && typeof value === 'object') {
    const out: Array<{ path: string; text: string }> = [];
    for (const [k, v] of Object.entries(value)) {
      out.push(...collectStringLeaves(v, prefix ? `${prefix}.${k}` : k));
    }
    return out;
  }
  return [];
}

test('i18n covers zh-hant, zh-hans, en with non-empty distinct strings and zero state impact', async () => {
  assert.deepEqual(SUPPORTED_LOCALES, ['zh-hant', 'zh-hans', 'en']);
  assert.equal(isLocale('zh-hant'), true);
  assert.equal(isLocale('zh-hans'), true);
  assert.equal(isLocale('en'), true);
  assert.equal(isLocale('fr'), false);

  const labels = SUPPORTED_LOCALES.map((loc) => getLocaleLabel(loc));
  assert.equal(new Set(labels).size, 3);

  const leavesByLocale = new Map<Locale, Map<string, string>>();
  for (const loc of SUPPORTED_LOCALES) {
    const dict = getMessages(loc);
    assert.equal(dict.locale, loc);
    const leaves = collectStringLeaves(dict);
    assert.ok(leaves.length > 30);
    const map = new Map<string, string>();
    for (const { path, text } of leaves) {
      assert.ok(text.trim().length > 0, `Empty i18n string at ${loc}:${path}`);
      map.set(path, text);
    }
    leavesByLocale.set(loc, map);
  }

  // Verify key UI messages are distinct across all 3 locales
  const distinctKeys = [
    'appSubtitle',
    'languageLabel',
    'rulesSummary',
    'copyInvite',
    'rpsHeading',
    'rpsMoves.rock',
    'phaseLabels.rps_commit',
    'objects.gun.name',
    'networkStatuses.connected_webrtc',
    'victoryBanner',
    'errors.CommitTamperError',
  ];
  for (const key of distinctKeys) {
    const values = SUPPORTED_LOCALES.map((loc) => leavesByLocale.get(loc)!.get(key));
    assert.equal(new Set(values).size, 3, `Expected 3 distinct translations for ${key}`);
  }

  // formatHistoryEvent across all event kinds & all 3 locales
  const events: readonly GameHistoryEvent[] = [
    { round: 1, kind: 'rps_tie', moves: { P1: 'rock', P2: 'rock' } },
    { round: 2, kind: 'rps_win', actor: 'P1', moves: { P1: 'paper', P2: 'rock' } },
    { round: 2, kind: 'rps_forfeit', actor: 'P2' },
    { round: 2, kind: 'build_castle', actor: 'P1' },
    { round: 6, kind: 'place_object', actor: 'P1', objectType: 'gun' },
    { round: 7, kind: 'upgrade_object', actor: 'P1', objectType: 'shield' },
    { round: 8, kind: 'attack', actor: 'P1', objectType: 'bomb', target: 'wall', damage: 3 },
    { round: 9, kind: 'attack', actor: 'P2', objectType: 'gun', target: 'castle', damage: 2 },
    { round: 9, kind: 'match_win', actor: 'P2' },
  ];

  for (const ev of events) {
    const formatted = SUPPORTED_LOCALES.map((loc) => formatHistoryEvent(loc, ev));
    for (const text of formatted) {
      assert.ok(text.trim().length > 0);
    }
    assert.equal(new Set(formatted).size, 3, `Expected 3 distinct formatted history lines for ${ev.kind}`);
  }

  // Locale storage & invariance against GameState + computeStateHash
  const mem = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
  };
  assert.equal(loadStoredLocale(storage), DEFAULT_LOCALE);

  const gameState = await winRoundAndAct(createInitialGameState('room-i18n'), 'P1', { type: 'build_castle' });
  const hashBefore = await computeStateHash(gameState);

  for (const loc of SUPPORTED_LOCALES) {
    saveStoredLocale(loc, storage);
    assert.equal(loadStoredLocale(storage), loc);
    for (const ev of gameState.history) {
      assert.ok(formatHistoryEvent(loc, ev).length > 0);
    }
  }
  assert.equal(await computeStateHash(gameState), hashBefore);
});

// ---------------------------------------------------------------------------
// 5. Deterministic State Hashing
// ---------------------------------------------------------------------------

test('computeStateHash and canonicalizeJson are deterministic and key-order invariant', async () => {
  assert.equal(
    canonicalizeJson({ z: 1, a: { d: 2, c: [3, { y: 4, x: 5 }] } }),
    canonicalizeJson({ a: { c: [3, { x: 5, y: 4 }], d: 2 }, z: 1 }),
  );

  const s1 = createInitialGameState('room-hash');
  const h1 = await computeStateHash(s1);
  const h2 = await computeStateHash(s1);
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);

  const s2 = await winRoundAndAct(s1, 'P1', { type: 'build_castle' });
  assert.notEqual(await computeStateHash(s2), h1);
});

// ---------------------------------------------------------------------------
// 6. M3: MQTT Room-Secret Crypto, Sync & Reconciliation, Fallback, Invites
// ---------------------------------------------------------------------------

function flipBase64UrlChar(input: string): string {
  const idx = Math.floor(input.length / 2);
  const current = input[idx];
  const replacement = current === 'A' ? 'B' : 'A';
  return input.slice(0, idx) + replacement + input.slice(idx + 1);
}

test('MQTT room-secret AES-256-GCM encryption, decryption, and tamper/secret rejection', async () => {
  const topicA1 = await mqttTopicForRoom('wp-room-alpha');
  const topicA2 = await mqttTopicForRoom('wp-room-alpha');
  const topicB = await mqttTopicForRoom('wp-room-beta');
  assert.equal(topicA1, topicA2);
  assert.notEqual(topicA1, topicB);
  assert.match(topicA1, /^world-peace\/v1\/[0-9a-f]{16}$/);

  const payload = {
    type: 'heartbeat_hash',
    sender: 'P1',
    round: 3,
    stateHash: 'a'.repeat(64),
  };
  const envelope = await encryptRoomMessage('wp-room-alpha', 'secret-1234', payload);
  assert.equal(envelope.v, 1);
  assert.ok(envelope.iv.length > 0 && envelope.ct.length > 0);

  const decrypted = await decryptRoomMessage<typeof payload>('wp-room-alpha', 'secret-1234', envelope);
  assert.deepEqual(decrypted, payload);

  // Wrong secret
  await assert.rejects(
    decryptRoomMessage('wp-room-alpha', 'wrong-secret', envelope),
  );
  // Wrong roomId (AAD + key binding)
  await assert.rejects(
    decryptRoomMessage('wp-room-beta', 'secret-1234', envelope),
  );
  // Tampered ciphertext
  await assert.rejects(
    decryptRoomMessage('wp-room-alpha', 'secret-1234', {
      ...envelope,
      ct: flipBase64UrlChar(envelope.ct),
    }),
  );
  // Tampered IV
  await assert.rejects(
    decryptRoomMessage('wp-room-alpha', 'secret-1234', {
      ...envelope,
      iv: flipBase64UrlChar(envelope.iv),
    }),
  );
  // Malformed envelopes
  await assert.rejects(decryptRoomMessage('wp-room-alpha', 'secret-1234', { v: 2, iv: envelope.iv, ct: envelope.ct }));
  await assert.rejects(decryptRoomMessage('wp-room-alpha', 'secret-1234', { v: 1, iv: 'abc', ct: envelope.ct }));
  await assert.rejects(decryptRoomMessage('wp-room-alpha', 'secret-1234', null));
});

test('SyncController filters echoes, resolves duplicate role claims via clientId, and rejects mismatched sender', async () => {
  const sentP1: WireMessage[] = [];
  const sentP2: WireMessage[] = [];
  const errorsP2: Error[] = [];
  let roleChangedTo: PlayerId | null = null;

  const p1 = new SyncController({
    initialState: createInitialGameState('room-sync-handshake'),
    localRole: 'P2',
    localClientId: '0001-smaller-client',
    sendMessage: (msg) => {
      sentP1.push(msg);
    },
  });

  const p2 = new SyncController({
    initialState: createInitialGameState('room-sync-handshake'),
    localRole: 'P2',
    localClientId: 'ffff-larger-client',
    sendMessage: (msg) => {
      sentP2.push(msg);
    },
    onRoleChange: (role) => {
      roleChangedTo = role;
    },
    onError: (err) => {
      errorsP2.push(err);
    },
  });

  assert.ok(generateClientId(16).length === 32);

  // Echo filtering: message with local clientId is ignored
  const hashBeforeEcho = await p1.getStateHash();
  await p1.handleIncomingMessage({
    type: 'delta',
    clientId: p1.getClientId(),
    sender: 'P2',
    seq: 1,
    op: { type: 'rps_commit', playerId: 'P2', round: 1, commitHash: 'b'.repeat(64) },
    prevHash: hashBeforeEcho,
    stateHash: 'c'.repeat(64),
  });
  assert.equal(await p1.getStateHash(), hashBeforeEcho);
  assert.equal(sentP1.length, 0);

  // Role handshake tie-breaker when both peers claim P2
  await p1.onPeerConnected();
  await p2.onPeerConnected();
  assert.equal(sentP1.length, 1);
  assert.equal(sentP2.length, 1);
  await p1.handleIncomingMessage(sentP2[0]);
  await p2.handleIncomingMessage(sentP1[0]);

  assert.equal(p1.getLocalRole(), 'P1');
  assert.equal(p2.getLocalRole(), 'P2');
  assert.equal(roleChangedTo, null);

  // Reject delta when op.playerId !== msg.sender
  await p2.handleIncomingMessage({
    type: 'delta',
    clientId: p1.getClientId(),
    sender: 'P1',
    seq: 1,
    op: { type: 'rps_commit', playerId: 'P2', round: 1, commitHash: 'd'.repeat(64) },
    prevHash: await p2.getStateHash(),
    stateHash: 'e'.repeat(64),
  });
  assert.equal(errorsP2.length, 1);
  assert.equal(p2.getState().commits.P1, null);
  assert.equal(p2.getState().commits.P2, null);
});

async function drainPairedBus(
  p1: SyncController,
  p2: SyncController,
  out1: WireMessage[],
  out2: WireMessage[],
  log: WireMessage[],
): Promise<void> {
  while (out1.length > 0 || out2.length > 0) {
    while (out1.length > 0) {
      const msg = out1.shift()!;
      log.push(msg);
      await p2.handleIncomingMessage(msg);
    }
    while (out2.length > 0) {
      const msg = out2.shift()!;
      log.push(msg);
      await p1.handleIncomingMessage(msg);
    }
  }
}

async function finishedPair() {
  let state = await buildCompleteCastle(createInitialGameState('room-rematch'), 'P1');
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 1 });
  state = await winRoundAndAct(state, 'P1', { type: 'attack', attackerObjectId: state.players.P1.objects[0].id });
  const out1: WireMessage[] = [];
  const out2: WireMessage[] = [];
  const p1 = new SyncController({ initialState: state, localRole: 'P1', sendMessage: msg => { out1.push(msg); } });
  const p2 = new SyncController({ initialState: state, localRole: 'P2', sendMessage: msg => { out2.push(msg); } });
  const drain = () => drainPairedBus(p1, p2, out1, out2, []);
  return { p1, p2, out1, out2, drain, state };
}

test('a rematch requires both players, resets the board and rejects previous match traffic', async () => {
  const { p1, p2, out1, out2, drain, state } = await finishedPair();
  const oldSnapshot: WireMessage = {
    type: 'sync_state', state, sender: 'P1', clientId: p1.getClientId(), stateHash: await p1.getStateHash(),
  };
  await p2.respondToRematch('accept');
  assert.equal(out2.length, 0);
  await p2.respondToRematch('request');
  const request = out2[0];
  await drain();
  assert.equal(p1.getRematchStatus(), 'received');
  assert.equal(p2.getRematchStatus(), 'sent');
  assert.equal(p1.getState().status, 'finished');
  await p1.respondToRematch('accept');
  const acceptance = out1[0];
  await drain();
  assert.deepEqual(p1.getState(), createInitialGameState(state.roomId));
  assert.deepEqual(p2.getState(), p1.getState());
  await p1.handleIncomingMessage(request);
  await p2.handleIncomingMessage(acceptance);
  await p2.handleIncomingMessage(oldSnapshot);
  await p2.respondToRematch('request');
  assert.equal(out2.length, 0);
  assert.equal(p2.getState().round, 1);
  await p1.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: 1, commitHash: 'a'.repeat(64) });
  await drain();
  assert.equal(p2.getState().commits.P1, 'a'.repeat(64));
  assert.equal(await p1.getStateHash(), await p2.getStateHash());
  const reloaded = new SyncController({ initialState: createInitialGameState(state.roomId), localRole: 'P2', sendMessage: () => {} });
  await p1.handleIncomingMessage(await reloaded.createHelloMessage());
  await reloaded.handleIncomingMessage(out1[0]);
  assert.deepEqual(reloaded.getState(), p1.getState());
});

test('declining or leaving preserves the result and invalidates a pending rematch', async () => {
  const { p1, p2, drain, out2, state } = await finishedPair();
  await p1.respondToRematch('request');
  await drain();
  await p2.respondToRematch('decline');
  await drain();
  assert.equal(p1.getRematchStatus(), 'declined');
  assert.deepEqual(p2.getState(), state);
  p1.clearRematch();
  p2.clearRematch();
  await p1.respondToRematch('request');
  await drain();
  await p2.respondToRematch('accept');
  p1.clearRematch();
  await p1.handleIncomingMessage(out2[0]);
  assert.deepEqual(p1.getState(), state);
  assert.equal(p1.getRematchStatus(), 'idle');
});

test('simultaneous rematch requests start one shared game', async () => {
  const { p1, p2, drain } = await finishedPair();
  await Promise.all([p1.respondToRematch('request'), p2.respondToRematch('request')]);
  await drain();
  assert.equal(p1.getState().phase, 'rps_commit');
  assert.equal(p2.getState().phase, 'rps_commit');
  const first = await p1.createHelloMessage();
  assert.ok(first.matchId);
  assert.equal(first.matchId, (await p2.createHelloMessage()).matchId);
});

test('SyncController fast-path deltas and concurrent commutative RPS converge without full snapshots', async () => {
  const roomId = 'room-sync-fast';
  const out1: WireMessage[] = [];
  const out2: WireMessage[] = [];
  const allWireMessages: WireMessage[] = [];

  const p1 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'client-p1',
    sendMessage: (msg) => {
      out1.push(msg);
    },
  });
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'client-p2',
    sendMessage: (msg) => {
      out2.push(msg);
    },
  });

  await p1.init();
  await p2.init();

  // 1) Concurrent commutative RPS tie round (both commit simultaneously from identical prevHash, then reveal simultaneously)
  const r1n1 = generateNonce(16);
  const r1n2 = generateNonce(16);
  const r1c1 = await computeCommitHash(roomId, 1, 'P1', 'rock', r1n1);
  const r1c2 = await computeCommitHash(roomId, 1, 'P2', 'rock', r1n2);

  await p1.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: 1, commitHash: r1c1 });
  await p2.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: r1c2 });
  await drainPairedBus(p1, p2, out1, out2, allWireMessages);

  assert.equal(p1.getState().phase, 'rps_reveal');
  assert.equal(p2.getState().phase, 'rps_reveal');
  assert.equal(await p1.getStateHash(), await p2.getStateHash());

  await p1.submitLocalOp({ type: 'rps_reveal', playerId: 'P1', round: 1, move: 'rock', nonce: r1n1 });
  await p2.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round: 1, move: 'rock', nonce: r1n2 });
  await drainPairedBus(p1, p2, out1, out2, allWireMessages);

  assert.equal(p1.getState().round, 2);
  assert.equal(p2.getState().round, 2);
  assert.equal(p1.getState().phase, 'rps_commit');
  assert.equal(await p1.getStateHash(), await p2.getStateHash());

  // 2) Fast-path deltas: P1 wins 4 castle builds + places gun + upgrades gun + destroys P2 unbuilt castle
  const playSyncedWinP1 = async (action: Parameters<typeof applyPlayerAction>[2]): Promise<void> => {
    const r = p1.getState().round;
    const n1 = generateNonce(16);
    const n2 = generateNonce(16);
    const c1 = await computeCommitHash(roomId, r, 'P1', 'paper', n1);
    const c2 = await computeCommitHash(roomId, r, 'P2', 'rock', n2);

    await p1.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: r, commitHash: c1 });
    await p2.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: r, commitHash: c2 });
    await drainPairedBus(p1, p2, out1, out2, allWireMessages);

    await p1.submitLocalOp({ type: 'rps_reveal', playerId: 'P1', round: r, move: 'paper', nonce: n1 });
    await p2.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round: r, move: 'rock', nonce: n2 });
    await drainPairedBus(p1, p2, out1, out2, allWireMessages);

    assert.equal(p1.getState().phase, 'action');
    assert.equal(p2.getState().phase, 'action');
    await p1.submitLocalOp({ type: 'action', playerId: 'P1', action });
    await drainPairedBus(p1, p2, out1, out2, allWireMessages);
    assert.equal(await p1.getStateHash(), await p2.getStateHash());
  };

  for (let i = 0; i < 4; i += 1) {
    await playSyncedWinP1({ type: 'build_castle' });
  }
  await playSyncedWinP1({ type: 'place_object', objectType: 'gun', slot: 0, seed: 77 });
  const gunId = p1.getState().players.P1.objects[0].id;
  await playSyncedWinP1({ type: 'upgrade_object', objectId: gunId });
  await playSyncedWinP1({ type: 'attack', attackerObjectId: gunId });

  assert.equal(p1.getState().status, 'finished');
  assert.equal(p1.getState().winner, 'P1');
  assert.equal(p2.getState().status, 'finished');
  assert.equal(p2.getState().winner, 'P1');
  assert.equal(await p1.getStateHash(), await p2.getStateHash());

  // No sync_request or sync_state was needed on the fast/commutative paths
  assert.equal(
    allWireMessages.some((m) => m.type === 'sync_request' || m.type === 'sync_state'),
    false,
  );
});

test('SyncController reconciles diverged peers, rejects invalid sync_state, and merges concurrent RPS commits', async () => {
  const roomId = 'room-reconcile';
  const out1: WireMessage[] = [];
  const out2: WireMessage[] = [];
  const errorsP2: Error[] = [];

  const p1 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'client-p1',
    sendMessage: (msg) => {
      out1.push(msg);
    },
  });
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'client-p2',
    sendMessage: (msg) => {
      out2.push(msg);
    },
    onError: (err) => {
      errorsP2.push(err);
    },
  });

  // Advance P1 locally while dropping deltas so P2 diverges at round 1
  const n1 = generateNonce(16);
  const n2 = generateNonce(16);
  const c1 = await computeCommitHash(roomId, 1, 'P1', 'scissors', n1);
  const c2 = await computeCommitHash(roomId, 1, 'P2', 'paper', n2);
  await p1.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: 1, commitHash: c1 });
  await p2.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: c2 });

  // Before delivering deltas, force a heartbeat check -> P1 & P2 hashes differ and P2 triggers sync_request -> sync_state
  // Specifically test Commutative RPS Merge when both peers have distinct local commits in sync_state!
  out1.length = 0;
  out2.length = 0;
  await p1.emitHeartbeat();
  assert.equal(out1.length, 1);
  await p2.handleIncomingMessage(out1.shift()!);
  // P2 emitted sync_request
  assert.equal(out2[0]?.type, 'sync_request');
  const log: WireMessage[] = [];
  await drainPairedBus(p1, p2, out1, out2, log);
  assert.ok(log.some((m) => m.type === 'sync_request'));
  assert.ok(log.some((m) => m.type === 'sync_state'));
  assert.equal(p1.getState().phase, 'rps_reveal');
  assert.equal(p2.getState().phase, 'rps_reveal');
  assert.equal(await p1.getStateHash(), await p2.getStateHash());

  // Finish round 1 on P1 only (P2 reveals to P1, then drop P1's deltas to P2) so P1 advances to round 2 with charsBuilt=1
  await p2.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round: 1, move: 'paper', nonce: n2 });
  await p1.handleIncomingMessage(out2.shift()!);
  await p1.submitLocalOp({ type: 'rps_reveal', playerId: 'P1', round: 1, move: 'scissors', nonce: n1 });
  await p1.submitLocalOp({ type: 'action', playerId: 'P1', action: { type: 'build_castle' } });
  out1.length = 0;

  assert.equal(p1.getState().round, 2);
  assert.equal(p2.getState().round, 1);
  assert.notEqual(await p1.getStateHash(), await p2.getStateHash());

  // Tampered sync_state (mismatched hash) and invalid GameState must be rejected by P2
  const hashBeforeBadSync = await p2.getStateHash();
  await p2.handleIncomingMessage({
    type: 'sync_state',
    clientId: p1.getClientId(),
    sender: 'P1',
    state: p1.getState(),
    stateHash: 'f'.repeat(64),
  });
  assert.equal(await p2.getStateHash(), hashBeforeBadSync);
  assert.ok(errorsP2.length >= 1);

  const invalidState = { ...p1.getState(), status: 'finished', winner: null } as unknown as GameState;
  await p2.handleIncomingMessage({
    type: 'sync_state',
    clientId: p1.getClientId(),
    sender: 'P1',
    state: invalidState,
    stateHash: await computeStateHash(p1.getState()),
  });
  assert.equal(await p2.getStateHash(), hashBeforeBadSync);

  // Heartbeat divergence triggers sync_request -> sync_state and reconciles P2 up to round 2
  await p1.emitHeartbeat();
  const reconcileLog: WireMessage[] = [];
  await drainPairedBus(p1, p2, out1, out2, reconcileLog);
  assert.ok(reconcileLog.some((m) => m.type === 'sync_request'));
  assert.ok(reconcileLog.some((m) => m.type === 'sync_state'));
  assert.equal(p2.getState().round, 2);
  assert.equal(p2.getState().players.P1.castle.charsBuilt, 1);
  assert.equal(await p2.getStateHash(), await p1.getStateHash());
});

interface MockTransportHandle {
  adapter: TransportAdapter;
  sent: WireMessage[];
  getDisconnected: () => boolean;
  triggerPeerJoin: (peerId: string) => void;
  triggerPeerLeave: (peerId: string) => void;
  deliverMessage: (msg: WireMessage, peerId: string) => void;
}

function createMockTransport(kind: TransportKind): MockTransportHandle {
  let msgHandler: ((msg: WireMessage, peerId: string) => void) | null = null;
  let joinHandler: ((peerId: string) => void) | null = null;
  let leaveHandler: ((peerId: string) => void) | null = null;
  let errorHandler: ((err: Error) => void) | null = null;
  let disconnected = false;
  const sent: WireMessage[] = [];

  const adapter: TransportAdapter = {
    kind,
    send: async (message) => {
      sent.push(message);
    },
    onMessage: (handler) => {
      msgHandler = handler;
    },
    onPeerJoin: (handler) => {
      joinHandler = handler;
    },
    onPeerLeave: (handler) => {
      leaveHandler = handler;
    },
    onError: (handler) => {
      errorHandler = handler;
    },
    disconnect: async () => {
      disconnected = true;
      void errorHandler;
    },
  };

  return {
    adapter,
    sent,
    getDisconnected: () => disconnected,
    triggerPeerJoin: (peerId) => {
      joinHandler?.(peerId);
    },
    triggerPeerLeave: (peerId) => {
      leaveHandler?.(peerId);
    },
    deliverMessage: (msg, peerId) => {
      msgHandler?.(msg, peerId);
    },
  };
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolveTimer) => {
    setTimeout(resolveTimer, ms);
  });
}

async function publicSession(role: PlayerId) {
  const rtc = createMockTransport('webrtc');
  const mqtt = createMockTransport('mqtt');
  const noop = () => {};
  const session = await createRoomSession({
    roomId: generateRoomId(), roomSecret: generateRoomSecret(), forcedRole: role,
    freshHost: role === 'P1', isPublic: true, tipCount: 1,
    webrtcTimeoutDraft: '50', mqttBrokersDraft: '', mqttConnectTimeoutMs: 500,
    transportFactories: {
      createWebRtcTransport: () => rtc.adapter,
      createMqttTransport: () => mqtt.adapter,
    },
    isActive: () => true, onRender: noop, onAutoReveal: noop, onResetSelection: noop,
    onAttackFx: noop, onMatchReset: noop, onPeerJoinedRoom: noop, onClearError: noop,
    onLastError: noop, onError: (code) => assert.fail(code),
  });
  await session.network.connect();
  const hello = (clientId: string, sender: PlayerId): WireMessage => ({
    type: 'hello', clientId, sender, round: 1, publicRoom: true, stateHash: session.stateHash,
    ...(sender === 'P1' && { selectedGuestId: session.sync.getClientId() }),
  });
  return { session, rtc, mqtt, hello };
}

test('a departed guest cannot claim a public room with a queued hello', async () => {
  const { session, rtc, mqtt, hello } = await publicSession('P1');
  try {
    rtc.triggerPeerJoin('old');
    rtc.deliverMessage(hello('guest-a', 'P2'), 'old');
    rtc.triggerPeerLeave('old');
    rtc.triggerPeerJoin('old'); // Reusing the ID must not revive the first hello.
    await session.sync.getStateHash();
    assert.equal(session.sync.getPeerClientId(), null);
    assert.equal(session.started, false);
    assert.equal(mqtt.getDisconnected(), false);
    rtc.triggerPeerJoin('new');
    rtc.deliverMessage(hello('guest-b', 'P2'), 'new');
    await session.sync.getStateHash();
    assert.equal(session.sync.getPeerClientId(), 'guest-b');
    assert.equal(session.started, true);
    assert.deepEqual([...session.greetedPeers], ['new']);
    assert.equal(session.transportStatus, 'connected_webrtc');
    assert.equal(mqtt.getDisconnected(), true);
  } finally {
    await session.network.disconnect();
  }
});

test('retry invalidates queued hellos even when the connection status stays the same', async () => {
  const { session, rtc, hello } = await publicSession('P1');
  try {
    rtc.triggerPeerJoin('old');
    rtc.deliverMessage(hello('old', 'P2'), 'old');
    await session.network.connect();
    await session.sync.getStateHash();
    assert.equal(session.sync.getPeerClientId(), null);
    assert.equal(session.started, false);
    assert.equal(session.transportStatus, 'connecting_webrtc');
  } finally {
    await session.network.disconnect();
  }
});

test('another WebRTC guest cannot block admission by the MQTT host during fallback', async () => {
  const { session, rtc, mqtt, hello } = await publicSession('P2');
  try {
    mqtt.triggerPeerJoin('transient');
    rtc.triggerPeerJoin('other-guest');
    rtc.deliverMessage(hello('other-guest', 'P2'), 'other-guest');
    await session.sync.getStateHash();
    assert.equal(session.started, false);
    assert.equal(mqtt.getDisconnected(), false);
    // MQTT remains subscribed during the asynchronous WebRTC shutdown.
    rtc.adapter.disconnect = async () => {
      mqtt.triggerPeerLeave('transient');
      mqtt.triggerPeerJoin('host');
      mqtt.deliverMessage(hello('host', 'P1'), 'host');
    };
    await waitMs(90);
    await session.sync.getStateHash();
    assert.equal(session.transportStatus, 'connected_mqtt');
    assert.equal(session.started, true);
    assert.deepEqual([...session.greetedPeers], ['host']);
    assert.equal(session.sync.getPeerClientId(), 'host');
  } finally {
    await session.network.disconnect();
  }
});

test('NetworkManager waits for both transports, starts WebRTC grace window on MQTT peer, and supports manual switch', async () => {
  // 1) Idle room keeps both WebRTC and MQTT open past webrtcTimeoutMs; fallback starts only after MQTT peer arrives
  const webrtcMock1 = createMockTransport('webrtc');
  const mqttMock1 = createMockTransport('mqtt');
  const statuses1: TransportStatus[] = [];
  const standbyEvents1: boolean[] = [];
  const received1: WireMessage[] = [];
  const joined1: string[] = [];

  const mgr1 = new NetworkManager({
    roomId: 'room-mgr-timeout',
    roomSecret: 'secret-mgr',
    webrtcTimeoutMs: 40,
    factories: {
      createWebRtcTransport: () => webrtcMock1.adapter,
      createMqttTransport: () => mqttMock1.adapter,
    },
  });
  mgr1.onStatusChange((s) => statuses1.push(s));
  mgr1.onStandbyMqttChange((ready) => standbyEvents1.push(ready));
  mgr1.onMessage((m) => received1.push(m));
  mgr1.onPeerJoin((p) => joined1.push(p));

  await mgr1.connect();
  assert.equal(mgr1.getStatus(), 'connecting_webrtc');
  assert.equal(mgr1.getActiveTransportKind(), 'webrtc');
  assert.equal(mgr1.isStandbyMqttReady(), true);
  assert.deepEqual(standbyEvents1, [true]);

  // Waiting alone in the room must NOT tear down WebRTC
  await waitMs(90);
  assert.equal(mgr1.getStatus(), 'connecting_webrtc');
  assert.equal(mgr1.getActiveTransportKind(), 'webrtc');
  assert.equal(webrtcMock1.getDisconnected(), false);
  assert.equal(mqttMock1.getDisconnected(), false);

  // If the MQTT peer leaves before timeout expires, fallback is canceled and WebRTC stays open
  mqttMock1.triggerPeerJoin('transient-peer');
  await waitMs(15);
  mqttMock1.triggerPeerLeave('transient-peer');
  await waitMs(60);
  assert.equal(mgr1.getStatus(), 'connecting_webrtc');
  assert.equal(webrtcMock1.getDisconnected(), false);

  // Once a peer stays on MQTT without WebRTC joining, promote standby MQTT and replay buffered messages
  const sampleMsg: WireMessage = {
    type: 'hello',
    clientId: 'peer-a',
    sender: 'P1',
    round: 1,
    stateHash: 'a'.repeat(64),
  };
  mqttMock1.triggerPeerJoin('mqtt-peer');
  mqttMock1.deliverMessage(sampleMsg, 'mqtt-peer');
  assert.equal(mgr1.getStatus(), 'connecting_webrtc');

  await waitMs(90);
  assert.equal(mgr1.getStatus(), 'connected_mqtt');
  assert.equal(mgr1.getActiveTransportKind(), 'mqtt');
  assert.equal(webrtcMock1.getDisconnected(), true);
  assert.deepEqual(statuses1, ['connecting_webrtc', 'falling_back_mqtt', 'connected_mqtt']);
  assert.deepEqual(standbyEvents1, [true, false]);
  assert.deepEqual(joined1, ['mqtt-peer']);
  assert.equal(received1.length, 1);

  await mgr1.send(sampleMsg);
  assert.equal(mqttMock1.sent.length, 1);

  await mgr1.disconnect();
  assert.equal(mgr1.getStatus(), 'disconnected');
  assert.equal(mqttMock1.getDisconnected(), true);

  // 2) Only an admitted WebRTC peer cancels fallback and closes standby MQTT.
  const webrtcMock2 = createMockTransport('webrtc');
  const mqttMock2 = createMockTransport('mqtt');
  const mqttMock2Fallback = createMockTransport('mqtt');
  let mqttCreatedCount = 0;

  const mgr2 = new NetworkManager({
    roomId: 'room-mgr-webrtc',
    roomSecret: 'secret-mgr',
    webrtcTimeoutMs: 60,
    factories: {
      createWebRtcTransport: () => webrtcMock2.adapter,
      createMqttTransport: () => {
        mqttCreatedCount += 1;
        return mqttCreatedCount === 1 ? mqttMock2.adapter : mqttMock2Fallback.adapter;
      },
    },
  });

  await mgr2.connect();
  await waitMs(10);
  assert.equal(mqttCreatedCount, 1);
  mqttMock2.triggerPeerJoin('mqtt-peer-2');
  webrtcMock2.triggerPeerJoin('rtc-peer-2');
  assert.equal(mgr2.getStatus(), 'connecting_webrtc');
  assert.equal(mqttMock2.getDisconnected(), false);
  mgr2.confirmWebRtcPeer();
  assert.equal(mgr2.getStatus(), 'connected_webrtc');
  assert.equal(mqttMock2.getDisconnected(), true);

  await waitMs(100);
  assert.equal(mgr2.getStatus(), 'connected_webrtc');
  assert.equal(mqttCreatedCount, 1);

  await mgr2.switchToMqtt();
  assert.equal(mgr2.getStatus(), 'connected_mqtt');
  assert.equal(mgr2.getActiveTransportKind(), 'mqtt');
  assert.equal(webrtcMock2.getDisconnected(), true);
  assert.equal(mqttCreatedCount, 2);
  await mgr2.disconnect();

  // 3) If WebRTC initialization throws, promote standby MQTT immediately without waiting
  const mqttMock3 = createMockTransport('mqtt');
  const mgr3 = new NetworkManager({
    roomId: 'room-mgr-no-rtc',
    roomSecret: 'secret-mgr',
    webrtcTimeoutMs: 10_000,
    factories: {
      createWebRtcTransport: () => {
        throw new Error('WebRTC unavailable');
      },
      createMqttTransport: () => mqttMock3.adapter,
    },
  });
  await mgr3.connect();
  assert.equal(mgr3.getStatus(), 'connected_mqtt');
  assert.equal(mgr3.getActiveTransportKind(), 'mqtt');
  await mgr3.disconnect();
});

test('invite URL build/parse round-trip and QR SVG generation', async () => {
  const roomId = generateRoomId();
  const roomSecret = generateRoomSecret();
  assert.match(roomId, /^wp-[0-9a-f]{12}$/);
  assert.match(roomSecret, /^[0-9a-f]{32}$/);

  const inviteUrl = buildInviteUrl('https://example.com/world-peace/#stale', roomId, roomSecret);
  assert.equal(inviteUrl, `https://example.com/world-peace/join/#room=${roomId}&k=${roomSecret}`);
  assert.equal(
    buildInviteUrl('https://example.com/world-peace/join/', roomId, roomSecret),
    `https://example.com/world-peace/join/#room=${roomId}&k=${roomSecret}`,
  );
  assert.equal(
    buildInviteUrl('https://example.com/index.html?webrtcTimeoutMs=5000', roomId, roomSecret),
    `https://example.com/join/?webrtcTimeoutMs=5000#room=${roomId}&k=${roomSecret}`,
  );
  assert.equal(
    buildInviteUrl('https://example.com/join/index.html', roomId, roomSecret),
    `https://example.com/join/#room=${roomId}&k=${roomSecret}`,
  );
  assert.equal(
    buildInviteUrl('https://example.com/world-peace', roomId, roomSecret),
    `https://example.com/world-peace/join/#room=${roomId}&k=${roomSecret}`,
  );
  assert.equal(
    buildInviteUrl('https://example.com/myjoin/', roomId, roomSecret),
    `https://example.com/myjoin/join/#room=${roomId}&k=${roomSecret}`,
  );

  assert.deepEqual(parseInviteParams(inviteUrl), { roomId, roomSecret });
  assert.deepEqual(parseInviteParams(`#room=${roomId}&k=${roomSecret}`), { roomId, roomSecret });
  assert.equal(parseInviteParams(''), null);
  assert.equal(parseInviteParams('https://example.com/#room=only-room'), null);
  assert.equal(parseInviteParams('https://example.com/#k=only-secret'), null);

  const qrSvg = await generateInviteQrSvg(inviteUrl);
  assert.ok(qrSvg.includes('<svg ') && qrSvg.includes('</svg>'));
  assert.ok(qrSvg.includes('<path ') || qrSvg.includes('<rect '));
});

// ---------------------------------------------------------------------------
// 7. Gate 2 Regression Tests (Edge-Case Integrity, Cross-Room, Races & Collision)
// ---------------------------------------------------------------------------

test('regression: validateGameState and SyncController reject tampered RPS reveals & contradictory pendingActionPlayer', async () => {
  const roomId = 'room-reg-tamper';
  const base = createInitialGameState(roomId);
  const n1 = generateNonce(16);
  const n2 = generateNonce(16);
  const c1 = await computeCommitHash(roomId, 1, 'P1', 'paper', n1);
  const c2 = await computeCommitHash(roomId, 1, 'P2', 'rock', n2);

  // 1) validateGameState invariants on commits/reveals/action
  assert.equal(
    validateGameState({
      ...base,
      phase: 'rps_reveal',
      commits: { P1: c1, P2: null },
    }),
    false,
  );
  assert.equal(
    validateGameState({
      ...base,
      phase: 'rps_commit',
      commits: { P1: c1, P2: null },
      reveals: { P1: { move: 'paper', nonce: n1 }, P2: null },
    }),
    false,
  );
  assert.equal(
    validateGameState({
      ...base,
      phase: 'action',
      pendingActionPlayer: 'P1',
      commits: { P1: c1, P2: null },
      reveals: { P1: { move: 'paper', nonce: n1 }, P2: { move: 'rock', nonce: n2 } },
    }),
    false,
  );
  assert.equal(
    validateGameState({
      ...base,
      phase: 'action',
      pendingActionPlayer: 'P1',
      commits: { P1: c1, P2: c2 },
      reveals: { P1: { move: 'rock', nonce: n1 }, P2: { move: 'rock', nonce: n2 } },
    }),
    false,
  );
  assert.equal(
    validateGameState({
      ...base,
      phase: 'action',
      pendingActionPlayer: 'P2', // contradictory: paper > rock => P1
      commits: { P1: c1, P2: c2 },
      reveals: { P1: { move: 'paper', nonce: n1 }, P2: { move: 'rock', nonce: n2 } },
    }),
    false,
  );

  // 2) SyncController rejects sync_state with tampered reveal even when stateHash matches tampered state
  const errors: Error[] = [];
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'client-p2',
    sendMessage: () => undefined,
    onError: (err) => errors.push(err),
  });
  const beforeHash = await p2.getStateHash();

  const tamperedActionState: GameState = {
    ...base,
    phase: 'action',
    pendingActionPlayer: 'P2', // matches tampered moves scissors > paper, fails commit verification
    commits: { P1: c1, P2: c2 },
    reveals: {
      P1: { move: 'paper', nonce: n1 },
      P2: { move: 'scissors', nonce: n2 }, // tampered move vs c2 ('rock')
    },
  };
  assert.equal(validateGameState(tamperedActionState), true);
  const tamperedHash = await computeStateHash(tamperedActionState);

  await p2.handleIncomingMessage({
    type: 'sync_state',
    clientId: 'client-p1',
    sender: 'P1',
    state: tamperedActionState,
    stateHash: tamperedHash,
  });

  assert.equal(await p2.getStateHash(), beforeHash);
  assert.equal(p2.getState().phase, 'rps_commit');
  assert.ok(errors.some((e) => e instanceof CommitTamperError));
});

test('regression: SyncController rejects cross-room sync_state even with valid stateHash and higher round', async () => {
  const errors: Error[] = [];
  const local = new SyncController({
    initialState: createInitialGameState('expected-room'),
    localRole: 'P2',
    localClientId: 'client-p2',
    sendMessage: () => undefined,
    onError: (err) => errors.push(err),
  });
  const beforeHash = await local.getStateHash();

  const foreignState = await winRoundAndAct(
    createInitialGameState('foreign-room'),
    'P1',
    { type: 'build_castle' },
  );
  const foreignHash = await computeStateHash(foreignState);

  await local.handleIncomingMessage({
    type: 'sync_state',
    clientId: 'client-p1',
    sender: 'P1',
    state: foreignState,
    stateHash: foreignHash,
  });

  assert.equal(local.getState().roomId, 'expected-room');
  assert.equal(local.getState().round, 1);
  assert.equal(await local.getStateHash(), beforeHash);
  assert.ok(errors.some((e) => e.message.includes('mismatched roomId')));
});

test('regression: NetworkManager ignores late WebRTC onPeerJoin during async teardown', async () => {
  let rtcJoinHandler: ((peerId: string) => void) | null = null;
  let mqttJoinHandler: ((peerId: string) => void) | null = null;
  let mqttMsgHandler: ((msg: WireMessage, peerId: string) => void) | null = null;
  const statuses: TransportStatus[] = [];

  const delayedWebRtc: TransportAdapter = {
    kind: 'webrtc',
    send: async () => undefined,
    onMessage: () => undefined,
    onPeerJoin: (h) => {
      rtcJoinHandler = h;
    },
    onPeerLeave: () => undefined,
    onError: () => undefined,
    disconnect: async () => {
      await waitMs(15);
      // Fire late peer join mid-teardown
      rtcJoinHandler?.('late-rtc-peer');
    },
  };

  const mockMqtt: TransportAdapter = {
    kind: 'mqtt',
    send: async () => undefined,
    onMessage: (h) => {
      mqttMsgHandler = h;
    },
    onPeerJoin: (h) => {
      mqttJoinHandler = h;
    },
    onPeerLeave: () => undefined,
    onError: () => undefined,
    disconnect: async () => undefined,
  };

  const mgr = new NetworkManager({
    roomId: 'room-teardown-race',
    roomSecret: 'secret-race',
    webrtcTimeoutMs: 25,
    factories: {
      createWebRtcTransport: () => delayedWebRtc,
      createMqttTransport: () => {
        void mqttMsgHandler;
        return mockMqtt;
      },
    },
  });
  mgr.onStatusChange((s) => statuses.push(s));

  await mgr.connect();
  await waitMs(10);
  const triggerMqttJoin = mqttJoinHandler as ((peerId: string) => void) | null;
  triggerMqttJoin?.('mqtt-peer');
  await waitMs(90);

  assert.deepEqual(statuses, ['connecting_webrtc', 'falling_back_mqtt', 'connected_mqtt']);
  assert.equal(mgr.getStatus(), 'connected_mqtt');
  assert.equal(mgr.getActiveTransportKind(), 'mqtt');
  await mgr.disconnect();
});

test('regression: pre-hello RPS commit + duplicate P2 role collision resets orphan commit, drops pre-handshake delta, and rejects post-handshake spoof', async () => {
  const roomId = 'room-collision-reset';
  const outA: WireMessage[] = [];
  const outB: WireMessage[] = [];
  const roleChangesA: PlayerId[] = [];
  const errorsA: Error[] = [];
  const errorsB: Error[] = [];

  const peerA = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: '000a-smaller-id',
    sendMessage: (msg) => {
      outA.push(msg);
    },
    onRoleChange: (r) => roleChangesA.push(r),
    onError: (err) => errorsA.push(err),
  });

  const peerB = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'ffff-larger-id',
    sendMessage: (msg) => {
      outB.push(msg);
    },
    onError: (err) => errorsB.push(err),
  });

  // Peer A commits before hello arrives (as P2); keep pre-hello delta in outA!
  const orphanNonce = generateNonce(16);
  const orphanHash = await computeCommitHash(roomId, 1, 'P2', 'rock', orphanNonce);
  await peerA.submitLocalOp({
    type: 'rps_commit',
    playerId: 'P2',
    round: 1,
    commitHash: orphanHash,
  });
  assert.equal(peerA.getState().commits.P2, orphanHash);
  assert.equal(outA[0]?.type, 'delta');

  // Now peers connect and emit hello, then drain BOTH pre-hello delta and hello messages on the wire
  await peerA.onPeerConnected();
  await peerB.onPeerConnected();
  const log: WireMessage[] = [];
  await drainPairedBus(peerA, peerB, outA, outB, log);

  // Pre-handshake duplicate-role delta dropped silently without errors; role collision resolved cleanly
  assert.equal(errorsA.length, 0);
  assert.equal(errorsB.length, 0);
  assert.deepEqual(roleChangesA, ['P1']);
  assert.equal(peerA.getLocalRole(), 'P1');
  assert.equal(peerB.getLocalRole(), 'P2');
  assert.equal(peerA.getState().commits.P1, null);
  assert.equal(peerA.getState().commits.P2, null);
  assert.equal(peerB.getState().commits.P1, null);
  assert.equal(peerB.getState().commits.P2, null);
  assert.equal(await peerA.getStateHash(), await peerB.getStateHash());

  // Both commit and reveal in round 1 after role reassignment -> cleanly reach action phase
  const n1 = generateNonce(16);
  const n2 = generateNonce(16);
  const c1 = await computeCommitHash(roomId, 1, 'P1', 'paper', n1);
  const c2 = await computeCommitHash(roomId, 1, 'P2', 'rock', n2);

  await peerA.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: 1, commitHash: c1 });
  await peerB.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: c2 });
  await drainPairedBus(peerA, peerB, outA, outB, log);

  await peerA.submitLocalOp({ type: 'rps_reveal', playerId: 'P1', round: 1, move: 'paper', nonce: n1 });
  await peerB.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round: 1, move: 'rock', nonce: n2 });
  await drainPairedBus(peerA, peerB, outA, outB, log);

  assert.equal(peerA.getState().phase, 'action');
  assert.equal(peerA.getState().pendingActionPlayer, 'P1');
  assert.equal(await peerA.getStateHash(), await peerB.getStateHash());

  // Post-handshake spoofed remote delta claiming localRole must emit onError and leave state unchanged
  const hashBeforeSpoofA = await peerA.getStateHash();
  await peerA.handleIncomingMessage({
    type: 'delta',
    clientId: peerB.getClientId(),
    sender: 'P1',
    seq: 99,
    op: { type: 'action', playerId: 'P1', action: { type: 'build_castle' } },
    prevHash: hashBeforeSpoofA,
    stateHash: 'a'.repeat(64),
  });
  assert.equal(errorsA.length, 1);
  assert.ok(errorsA[0].message.includes('claiming local role'));
  assert.equal(await peerA.getStateHash(), hashBeforeSpoofA);

  const hashBeforeSpoofB = await peerB.getStateHash();
  await peerB.handleIncomingMessage({
    type: 'delta',
    clientId: peerA.getClientId(),
    sender: 'P2',
    seq: 99,
    op: { type: 'action', playerId: 'P2', action: { type: 'build_castle' } },
    prevHash: hashBeforeSpoofB,
    stateHash: 'b'.repeat(64),
  });
  assert.equal(errorsB.length, 1);
  assert.ok(errorsB[0].message.includes('claiming local role'));
  assert.equal(await peerB.getStateHash(), hashBeforeSpoofB);
});

test('rps_forfeit ends commit phase for opponent, validates cleanly, and converges over sync race', async () => {
  const roomId = 'room-forfeit';
  const base = createInitialGameState(roomId);

  // Engine guards
  assert.throws(
    () => forfeitRpsRound(base, { playerId: 'P1', round: 1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'OPPONENT_NOT_COMMITTED',
  );
  const oppCommitted = submitRpsCommit(base, { playerId: 'P2', round: 1, commitHash: 'b'.repeat(64) });
  assert.throws(
    () => forfeitRpsRound(oppCommitted, { playerId: 'P1', round: 2 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'WRONG_ROUND',
  );
  const committed = submitRpsCommit(base, { playerId: 'P1', round: 1, commitHash: 'a'.repeat(64) });
  assert.throws(
    () => forfeitRpsRound(committed, { playerId: 'P1', round: 1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'DUPLICATE_COMMIT',
  );

  const forfeited = await applyGameOp(oppCommitted, { type: 'rps_forfeit', playerId: 'P1', round: 1 });
  assert.equal(forfeited.phase, 'action');
  assert.equal(forfeited.pendingActionPlayer, 'P2');
  assert.deepEqual(forfeited.commits, { P1: null, P2: null });
  assert.deepEqual(forfeited.reveals, { P1: null, P2: null });
  assert.deepEqual(forfeited.history.at(-1), { round: 1, kind: 'rps_forfeit', actor: 'P1' });
  assert.equal(validateGameState(forfeited), true);

  // Invalid if winner/loser mismatched or commit left behind
  assert.equal(validateGameState({ ...forfeited, pendingActionPlayer: 'P1' }), false);
  assert.equal(validateGameState({ ...forfeited, commits: { P1: null, P2: 'b'.repeat(64) } }), false);
  assert.throws(
    () => forfeitRpsRound(forfeited, { playerId: 'P2', round: 1 }),
    (err: unknown) => err instanceof GameRuleError && err.code === 'INVALID_PHASE',
  );

  // P2 commits first, P1 receives it, then P1 forfeits -> converges without error
  const out1: WireMessage[] = [];
  const out2: WireMessage[] = [];
  const errors1: Error[] = [];
  const p1 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'forfeit-p1',
    sendMessage: (m) => { out1.push(m); },
    onError: (e) => errors1.push(e),
  });
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'forfeit-p2',
    sendMessage: (m) => { out2.push(m); },
  });
  await p1.init();
  await p2.init();
  const log: WireMessage[] = [];
  await p2.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: 'c'.repeat(64) });
  await drainPairedBus(p1, p2, out1, out2, log);
  await p1.submitLocalOp({ type: 'rps_forfeit', playerId: 'P1', round: 1 });
  await drainPairedBus(p1, p2, out1, out2, log);

  assert.equal(errors1.length, 0);
  assert.equal(p1.getState().phase, 'action');
  assert.equal(p2.getState().phase, 'action');
  assert.equal(p1.getState().pendingActionPlayer, 'P2');
  assert.equal(p2.getState().pendingActionPlayer, 'P2');
  assert.equal(await p1.getStateHash(), await p2.getStateHash());

  // Cannot spoof a forfeit for the opponent
  const hashBeforeSpoof = await p1.getStateHash();
  await p1.handleIncomingMessage({
    type: 'delta',
    clientId: p2.getClientId(),
    sender: 'P2',
    seq: 99,
    op: { type: 'rps_forfeit', playerId: 'P1', round: 2 },
    prevHash: hashBeforeSpoof,
    stateHash: 'd'.repeat(64),
  });
  assert.ok(errors1.length >= 1);
  assert.equal(await p1.getStateHash(), hashBeforeSpoof);
});

test('connecting screen and match countdowns render expected metadata', () => {
  const connecting = renderConnecting({
    locale: 'en',
    method: 'WebRTC',
    countdownSec: 9,
    waitingPeer: false,
    failed: false,
    timedOut: false,
    tipIndex: 0,
  });
  assert.ok(connecting.includes('Connecting via WebRTC'));
  assert.ok(connecting.includes('data-countdown="connect">9s<'));
  assert.ok(connecting.includes(getHelp('en').rules[0][0]));

  const base = createInitialGameState('room-ui-timers');
  const rpsWaitingBoth = renderMatch({
    state: base, role: 'P1', locale: 'zh-hant', selection: { mode: 'idle' },
    portrait: true, wobble: 1, committing: false, canRetryReveal: false,
    offline: false, rpsCountdown: 58,
  });
  assert.ok(!rpsWaitingBoth.includes('data-countdown="rps"'));

  const rpsOpponentReady = submitRpsCommit(base, { playerId: 'P2', round: 1, commitHash: 'a'.repeat(64) });
  const rps = renderMatch({
    state: rpsOpponentReady, role: 'P1', locale: 'zh-hant', selection: { mode: 'idle' },
    portrait: true, wobble: 1, committing: false, canRetryReveal: false,
    offline: false, rpsCountdown: 58,
  });
  assert.ok(rps.includes('data-countdown="rps">58s<'));

  const off = renderMatch({
    state: base, role: 'P1', locale: 'zh-hant', selection: { mode: 'idle' },
    portrait: true, wobble: 1, committing: false, canRetryReveal: false,
    offline: true, offlineCountdown: 27, offlineTimedOut: false,
  });
  assert.ok(off.includes('data-countdown="offline">27s<'));

  const expired = renderMatch({
    state: base, role: 'P1', locale: 'zh-hant', selection: { mode: 'idle' },
    portrait: true, wobble: 1, committing: false, canRetryReveal: false,
    offline: true, offlineCountdown: 0, offlineTimedOut: true,
  });
  assert.ok(expired.includes(getUiCopy('zh-hant').opponentLeft));
});

test('joining an empty room times out across transports, retry resets the deadline, hosts keep waiting', () => {
  const state = createInitialGameState('room-join');
  const guest: TimerSessionState = {
    started: false, freshHost: false, transportStatus: 'connecting_webrtc',
    connectDeadlineMs: null, connectWaitingPeer: false, connectTimedOut: false,
    offlineDeadlineMs: null, offlineTimedOut: false, rpsTimerKey: '', rpsDeadlineMs: null,
    rpsForfeitInFlight: false, commitInFlight: false, tipIndex: 0, tipNextAtMs: 6000,
    greetedPeers: new Set(), sync: { getState: () => state, getLocalRole: () => 'P2' },
  };
  const host = { ...guest, freshHost: true };
  syncSessionTimers(guest, 3, 0);
  assert.equal(guest.connectDeadlineMs, JOIN_TIMEOUT_MS);
  syncSessionTimers(guest, 3, JOIN_TIMEOUT_MS - 1);
  assert.equal(guest.connectTimedOut, false);
  assert.equal(syncSessionTimers(guest, 3, JOIN_TIMEOUT_MS).changed, true);
  assert.equal(guest.connectTimedOut, true);
  guest.connectTimedOut = false;
  guest.connectDeadlineMs = null;
  syncSessionTimers(guest, 3, JOIN_TIMEOUT_MS);
  guest.transportStatus = 'connected_mqtt';
  guest.connectWaitingPeer = true;
  syncSessionTimers(guest, 3, JOIN_TIMEOUT_MS + 1);
  assert.equal(guest.connectDeadlineMs, 2 * JOIN_TIMEOUT_MS);
  assert.equal(guest.connectTimedOut, false);
  syncSessionTimers(guest, 3, 2 * JOIN_TIMEOUT_MS);
  assert.equal(guest.connectTimedOut, true);
  syncSessionTimers(host, 3, 0);
  syncSessionTimers(host, 3, 2 * JOIN_TIMEOUT_MS);
  assert.equal(host.connectDeadlineMs, null);
  assert.equal(host.connectTimedOut, false);
});

test('republishing the same room survives close and clear on an existing public board', async () => {
  const messages: string[] = [];
  const options = {
    roomId: generateRoomId(), roomSecret: generateRoomSecret(), code: generateShortCode(),
    locale: 'en' as const, listing: { seq: 0, createdAt: 0 },
    connect: async () => Object.assign(new EventEmitter(), {
      connected: true,
      publish(_topic: string, payload: string, _opts: unknown, done: () => void) {
        messages.push(payload);
        done();
      },
      end(_force: boolean, done: () => void) { done(); },
    }) as unknown as MqttClient,
  };
  const first = new PublicLobbyPublisher(options);
  const second = new PublicLobbyPublisher(options);
  try {
    await first.publish();
    await Promise.all([first.unpublish(), second.publish()]);
    const board = new LobbyDirectory();
    const topic = lobbyTopicForRoom(options.roomId);
    const events = await Promise.all(messages.map((payload) => verifyLobbyMessage(topic, payload)));
    assert.deepEqual(events.map(event => event.kind), ['open', 'closed', 'clear', 'open']);
    for (const event of events) assert.equal(board.apply(event).accepted, true);
    assert.equal(board.list()[0].seq, 3);
    assert.equal(board.apply(events[1]).reason, 'replayed_seq');
    assert.equal(board.list()[0].roomId, options.roomId);
  } finally {
    await first.unpublish();
    await second.unpublish();
  }
});

test('a failed lobby clear releases republishing on socket close or missing acknowledgements', async () => {
  for (const failure of ['close', 'timeout']) {
    let connections = 0;
    const ends: boolean[] = [];
    const options = {
      roomId: generateRoomId(), roomSecret: generateRoomSecret(), code: generateShortCode(),
      locale: 'en' as const, listing: { seq: 0, createdAt: 0 },
      connectTimeoutMs: failure === 'close' ? 5000 : 50,
      connect: async () => {
        const first = ++connections === 1;
        const client = Object.assign(new EventEmitter(), {
          connected: true,
          publish(_topic: string, payload: string, _opts: unknown, done: () => void) {
            if (!first || (payload && JSON.parse(payload).status === 'open')) return done();
            if (!payload && failure === 'close') {
              client.connected = false;
              client.emit('close');
            }
            // No callback for either of the first publisher's close packets.
          },
          end(force: boolean, done?: () => void) {
            ends.push(force);
            done?.();
          },
        });
        return client as unknown as MqttClient;
      },
    };
    const first = new PublicLobbyPublisher(options);
    const second = new PublicLobbyPublisher(options);
    await first.publish();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([first.unpublish(), second.publish()]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`republish stalled after ${failure}`)), 1000);
        }),
      ]);
      assert.deepEqual(ends, [true]);
      assert.equal(connections, 2);
      assert.equal(second.isActive(), true);
    } finally {
      clearTimeout(timer);
      await second.unpublish();
    }
  }
});

test('initial lobby publish rejects on socket close or missing acknowledgement', async () => {
  for (const failure of ['close', 'timeout']) {
    const ends: boolean[] = [];
    const options = {
      roomId: generateRoomId(), roomSecret: generateRoomSecret(), code: generateShortCode(),
      locale: 'en' as const, listing: { seq: 0, createdAt: 0 },
      connectTimeoutMs: failure === 'close' ? 5000 : 50,
      connect: async () => {
        const client = Object.assign(new EventEmitter(), {
          connected: true,
          publish(_topic: string, _payload: string, _opts: unknown, _done: () => void) {
            if (failure === 'close') {
              client.connected = false;
              client.emit('close');
            }
            // Never invokes ack callback.
          },
          end(force: boolean, done?: () => void) {
            ends.push(force);
            done?.();
          },
        });
        return client as unknown as MqttClient;
      },
    };
    const publisher = new PublicLobbyPublisher(options);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        assert.rejects(publisher.publish()),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`initial publish stalled after ${failure}`)), 500);
        }),
      ]);
      await publisher.unpublish();
      assert.equal(publisher.isActive(), false);
      assert.deepEqual(ends, [true]);
    } finally {
      clearTimeout(timer);
      await publisher.unpublish();
    }
  }
});

test('public lobby validates signed short-code listings and blocks tampering, free text, and cross-topic spoofs', async () => {
  for (let i = 0; i < 20; i += 1) {
    assert.match(generateShortCode(), SHORT_CODE_RE);
  }

  const now = 1_700_000_000_000;
  const roomId = 'wp-a1b2c3d4e5f6';
  const otherRoomId = 'wp-001122334455';
  const roomSecret = '0123456789abcdef0123456789abcdef';
  const code = 'AB3K-9X2M';
  const topic = lobbyTopicForRoom(roomId);
  const identity = await createLobbyHostIdentity();

  const openMsg = await signLobbyOpenMessage(identity, {
    roomId,
    roomSecret,
    code,
    locale: 'en',
    seq: 1,
    createdAt: now - 5_000,
    updatedAt: now - 1_000,
    expiresAt: now + 50_000,
  });

  const verified = await verifyLobbyMessage(topic, JSON.stringify(openMsg), now);
  assert.equal(verified.kind, 'open');
  assert.equal(topic, `world-peace/v2/lobby/${roomId}`);
  assert.equal(openMsg.v, 2);
  assert.deepEqual(await verifyLobbyMessage(`world-peace/v1/lobby/${roomId}`, '', now),
    { kind: 'invalid', reason: 'invalid_topic' });
  assert.deepEqual(await verifyLobbyMessage(topic, JSON.stringify({ ...openMsg, v: 1 }), now),
    { kind: 'invalid', reason: 'bad_version' });

  // Empty payload clears topic
  const clearRes = await verifyLobbyMessage(topic, '', now);
  assert.deepEqual(clearRes, { kind: 'clear', roomId });

  // Cross-topic copy is rejected
  const crossTopic = await verifyLobbyMessage(lobbyTopicForRoom(otherRoomId), JSON.stringify(openMsg), now);
  assert.equal(crossTopic.kind, 'invalid');
  assert.equal(crossTopic.reason, 'topic_mismatch');

  // Tampered field fails signature check
  const tamperedCode = await verifyLobbyMessage(topic, JSON.stringify({ ...openMsg, code: 'ZZZZ-2222' }), now);
  assert.equal(tamperedCode.kind, 'invalid');
  assert.equal(tamperedCode.reason, 'invalid_signature');

  // Extra free-text field rejected
  const extraField = await verifyLobbyMessage(topic, JSON.stringify({ ...openMsg, name: '<script>alert(1)</script>' }), now);
  assert.equal(extraField.kind, 'invalid');
  assert.equal(extraField.reason, 'unexpected_keys');

  // Oversized payload rejected
  const oversized = await verifyLobbyMessage(topic, 'x'.repeat(LOBBY_MAX_PAYLOAD_BYTES + 1), now);
  assert.equal(oversized.kind, 'invalid');
  assert.equal(oversized.reason, 'payload_too_large');

  // Expired message rejected
  const expiredRes = await verifyLobbyMessage(topic, JSON.stringify(openMsg), now + LOBBY_HEARTBEAT_TTL_MS + 1_000);
  assert.equal(expiredRes.kind, 'invalid');

  // Bad short code rejected even if somehow signed (via direct payload check)
  const badCodePayload = JSON.stringify({ ...openMsg, code: 'free-text' });
  const badCodeRes = await verifyLobbyMessage(topic, badCodePayload, now);
  assert.equal(badCodeRes.kind, 'invalid');
  assert.equal(badCodeRes.reason, 'bad_short_code');

  // Bad topic rejected
  const badTopicRes = await verifyLobbyMessage('world-peace/v2/lobby/not-valid', JSON.stringify(openMsg), now);
  assert.equal(badTopicRes.kind, 'invalid');
  assert.equal(badTopicRes.reason, 'invalid_topic');
});

test('LobbyDirectory blocks replays, host hijacks, post-close resurrection, floods, and directory overflow', async () => {
  const now = 1_700_000_000_000;
  const roomId = 'wp-a1b2c3d4e5f6';
  const roomSecret = '0123456789abcdef0123456789abcdef';
  const topic = lobbyTopicForRoom(roomId);
  const host = await createLobbyHostIdentity();
  const attacker = await createLobbyHostIdentity();
  const dir = new LobbyDirectory(2);

  const open1 = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyOpenMessage(host, {
    roomId, roomSecret, code: 'K7M2-P9Q4', locale: 'zh-hant', seq: 1,
    createdAt: now - 5_000, updatedAt: now - 2_000, expiresAt: now + 50_000,
  })), now);
  const open2 = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyOpenMessage(host, {
    roomId, roomSecret, code: 'K7M2-P9Q4', locale: 'zh-hant', seq: 2,
    createdAt: now - 5_000, updatedAt: now - 1_000, expiresAt: now + 55_000,
  })), now);
  const open3 = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyOpenMessage(host, {
    roomId, roomSecret, code: 'K7M2-P9Q4', locale: 'zh-hant', seq: 3,
    createdAt: now - 5_000, updatedAt: now, expiresAt: now + 59_000,
  })), now);
  const hijack = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyOpenMessage(attacker, {
    roomId, roomSecret, code: 'FAKE-9999', locale: 'en', seq: 99,
    createdAt: now - 1_000, updatedAt: now, expiresAt: now + 59_000,
  })), now);
  const fakeClose = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyClosedMessage(attacker, {
    roomId, seq: 100, createdAt: now - 1_000, updatedAt: now, expiresAt: now + 59_000,
  })), now);
  const realClose = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyClosedMessage(host, {
    roomId, seq: 4, createdAt: now - 5_000, updatedAt: now, expiresAt: now + 59_000,
  })), now);

  assert.equal(dir.apply(open1, now).accepted, true);
  assert.equal(dir.apply(open2, now).accepted, true);
  assert.equal(dir.list(now).length, 1);

  // Replay older seq blocked
  const replay = dir.apply(open1, now);
  assert.equal(replay.accepted, false);
  assert.equal(replay.reason, 'replayed_seq');

  // Hijack open & close by attacker hostPub blocked
  assert.equal(dir.apply(hijack, now).reason, 'host_mismatch');
  assert.equal(dir.apply(fakeClose, now).reason, 'host_mismatch');
  assert.equal(dir.list(now).length, 1);

  // Real close removes entry and blocks resurrecting via seq 3 or seq 5
  assert.equal(dir.apply(realClose, now).accepted, true);
  assert.equal(dir.list(now).length, 0);
  assert.equal(dir.apply(open3, now).reason, 'replayed_seq');
  const open5 = await verifyLobbyMessage(topic, JSON.stringify(await signLobbyOpenMessage(host, {
    roomId, roomSecret, code: 'K7M2-P9Q4', locale: 'zh-hant', seq: 5,
    createdAt: now - 5_000, updatedAt: now, expiresAt: now + 59_000,
  })), now);
  assert.equal(dir.apply(open5, now).reason, 'already_closed');

  // Directory max capacity cap
  const id2 = 'wp-111111111111';
  const id3 = 'wp-222222222222';
  const id4 = 'wp-333333333333';
  const h2 = await createLobbyHostIdentity();
  const h3 = await createLobbyHostIdentity();
  const h4 = await createLobbyHostIdentity();
  assert.equal(dir.apply(await verifyLobbyMessage(lobbyTopicForRoom(id2), JSON.stringify(await signLobbyOpenMessage(h2, {
    roomId: id2, roomSecret, code: 'BBBB-2222', locale: 'en', seq: 1,
    createdAt: now, updatedAt: now, expiresAt: now + 50_000,
  })), now), now).accepted, true);
  assert.equal(dir.apply(await verifyLobbyMessage(lobbyTopicForRoom(id3), JSON.stringify(await signLobbyOpenMessage(h3, {
    roomId: id3, roomSecret, code: 'CCCC-3333', locale: 'en', seq: 1,
    createdAt: now, updatedAt: now, expiresAt: now + 50_000,
  })), now), now).accepted, true);
  const overflow = dir.apply(await verifyLobbyMessage(lobbyTopicForRoom(id4), JSON.stringify(await signLobbyOpenMessage(h4, {
    roomId: id4, roomSecret, code: 'DDDD-4444', locale: 'en', seq: 1,
    createdAt: now, updatedAt: now, expiresAt: now + 50_000,
  })), now), now);
  assert.equal(overflow.accepted, false);
  assert.equal(overflow.reason, 'directory_full');

  // Rate limit blocks update floods from same room/host
  const floodDir = new LobbyDirectory();
  const fh = await createLobbyHostIdentity();
  const fId = 'wp-444444444444';
  const fTopic = lobbyTopicForRoom(fId);
  let lastAccepted = true;
  let lastReason: string | undefined;
  for (let seq = 1; seq <= LOBBY_MAX_UPDATES_PER_WINDOW + 1; seq += 1) {
    const msg = await verifyLobbyMessage(fTopic, JSON.stringify(await signLobbyOpenMessage(fh, {
      roomId: fId, roomSecret, code: 'EEEE-5555', locale: 'en', seq,
      createdAt: now, updatedAt: now, expiresAt: now + 50_000,
    })), now);
    const res = floodDir.apply(msg, now);
    lastAccepted = res.accepted;
    lastReason = res.reason;
  }
  assert.equal(lastAccepted, false);
  assert.equal(lastReason, 'rate_limited');
});

test('SyncController strictPeerLock blocks 3rd-party hijack and delta replays', async () => {
  const roomId = 'wp-aabbccddeeff';
  const outP1: WireMessage[] = [];
  const p1 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'host-client-0001',
    strictPeerLock: true,
    sendMessage: (msg) => { outP1.push(msg); },
  });
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'guest-client-0002',
    strictPeerLock: true,
    sendMessage: () => {},
  });

  await p1.handleIncomingMessage(await p2.createHelloMessage());
  assert.equal(p1.getPeerClientId(), 'guest-client-0002');
  assert.equal(p1.getLocalRole(), 'P1');

  // 3rd party tries to flip P1's role using a lexicographically smaller clientId
  const hashBefore = await p1.getStateHash();
  await p1.handleIncomingMessage({
    type: 'hello',
    clientId: '0000-attacker',
    sender: 'P1',
    round: 1,
    stateHash: hashBefore,
  });
  assert.equal(p1.getLocalRole(), 'P1');
  assert.equal(p1.getPeerClientId(), 'guest-client-0002');

  // Legitimate delta from P2 accepted (seq 1)
  const p2CommitHash = 'a'.repeat(64);
  let p2Delta: WireMessage | null = null;
  const p2WithCapture = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'guest-client-0002',
    strictPeerLock: true,
    sendMessage: (msg) => { p2Delta = msg; },
  });
  await p2WithCapture.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: p2CommitHash });
  assert.ok(p2Delta);
  await p1.handleIncomingMessage(p2Delta);
  assert.equal(p1.getState().commits.P2, p2CommitHash);

  // 3rd party tries to inject a higher-round sync_state
  const fakeState = { ...createInitialGameState(roomId), round: 99 };
  await p1.handleIncomingMessage({
    type: 'sync_state',
    clientId: '0000-attacker',
    sender: 'P2',
    state: fakeState,
    stateHash: await computeStateHash(fakeState),
  });
  assert.equal(p1.getState().round, 1);

  // Replayed delta with same seq=1 is ignored
  const stateBeforeReplay = await p1.getStateHash();
  await p1.handleIncomingMessage(p2Delta);
  assert.equal(await p1.getStateHash(), stateBeforeReplay);
});

test('renderPublicBoard shows short code and locale without exposing roomSecret in HTML', () => {
  const secret = 'deadbeefcafebabe0123456789abcdef';
  const html = renderPublicBoard({
    locale: 'en',
    wobbleValue: 10,
    joinInputDraft: '',
    webrtcTimeoutDraft: '10000',
    mqttBrokersDraft: '',
    selection: { mode: 'idle' },
    lastError: '',
    inviteCopied: false,
    publicStatus: 'ready',
    publicEntries: [{
      roomId: 'wp-a1b2c3d4e5f6',
      roomSecret: secret,
      code: 'K7M2-P9Q4',
      locale: 'zh-hant',
      hostPub: 'A'.repeat(87),
      seq: 1,
      createdAt: Date.now() - 8_000,
      updatedAt: Date.now(),
      expiresAt: Date.now() + 50_000,
    }],
    session: null,
  });
  assert.ok(html.includes('K7M2-P9Q4'));
  assert.ok(html.includes('繁'));
  assert.ok(html.includes('wp-a1b2c3d4e5f6'));
  assert.ok(!html.includes(secret));
});

test('MQTT broker pinning spreads rooms across all brokers and defaults to 1 unless multi-broker is selected', () => {
  const seen = new Set<number>();
  for (let i = 0; i < 60; i += 1) {
    const id = `wp-room-${i}`;
    const idx = selectPinnedBrokerIndex(id, DEFAULT_MQTT_BROKERS.length);
    assert.ok(idx >= 0 && idx < DEFAULT_MQTT_BROKERS.length);
    assert.equal(idx, selectPinnedBrokerIndex(id, DEFAULT_MQTT_BROKERS.length));
    seen.add(idx);
  }
  assert.equal(seen.size, DEFAULT_MQTT_BROKERS.length);

  const single = resolveMqttBrokers('wp-room-pinned', DEFAULT_MQTT_BROKERS, false);
  assert.equal(single.length, 1);
  assert.equal(single[0], DEFAULT_MQTT_BROKERS[selectPinnedBrokerIndex('wp-room-pinned', DEFAULT_MQTT_BROKERS.length)]);

  const overridden = resolveMqttBrokers('wp-room-pinned', DEFAULT_MQTT_BROKERS, false, 2);
  assert.deepEqual(overridden, [DEFAULT_MQTT_BROKERS[2]]);

  const multi = resolveMqttBrokers('wp-room-pinned', DEFAULT_MQTT_BROKERS, true);
  assert.deepEqual(multi, [...DEFAULT_MQTT_BROKERS]);

  const debugDefault = renderDebugContent({
    locale: 'en',
    wobbleValue: 10,
    joinInputDraft: '',
    webrtcTimeoutDraft: '10000',
    mqttBrokersDraft: '',
    selection: { mode: 'idle' },
    lastError: '',
    inviteCopied: false,
    publicStatus: 'idle',
    publicEntries: [],
    session: null,
  });
  assert.equal(debugDefault.match(/data-field="mqtt-broker-toggle"[^>]* checked/g)?.length, 1);

  const debugAll = renderDebugContent({
    locale: 'en',
    wobbleValue: 10,
    joinInputDraft: '',
    webrtcTimeoutDraft: '10000',
    mqttBrokersDraft: DEFAULT_MQTT_BROKERS.join(', '),
    selection: { mode: 'idle' },
    lastError: '',
    inviteCopied: false,
    publicStatus: 'idle',
    publicEntries: [],
    session: null,
  });
  assert.equal(debugAll.match(/data-field="mqtt-broker-toggle"[^>]* checked/g)?.length, 3);
});

test('attack FX builds accurate gun and bomb carryover animations and renders SVG overlay', async () => {
  let state = createInitialGameState('room-fx');
  state = await buildCompleteCastle(state, 'P1');
  state = await buildCompleteCastle(state, 'P2');
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 11 });
  const gunId = state.players.P1.objects[0].id;
  state = await winRoundAndAct(state, 'P1', { type: 'place_object', objectType: 'bomb', slot: 1, seed: 12 });
  const bombId = state.players.P1.objects.find((o) => o.slot === 1)!.id;
  state = await winRoundAndAct(state, 'P1', { type: 'upgrade_object', objectId: bombId }); // Lv2 -> 3 dmg
  state = await winRoundAndAct(state, 'P2', { type: 'place_object', objectType: 'wall', slot: 0, seed: 21 });
  const wallId = state.players.P2.objects[0].id;
  state = await winRoundAndAct(state, 'P2', { type: 'place_object', objectType: 'shield', slot: 1, seed: 22 });
  const shieldId = state.players.P2.objects.find((o) => o.slot === 1)!.id;

  // Gun attack -> single target, no splash
  const gunReady = await playRpsRound(state, 'paper', 'rock');
  const gunOp = { type: 'action' as const, playerId: 'P1' as const, action: { type: 'attack' as const, attackerObjectId: gunId, targetObjectId: wallId } };
  const afterGun = applyPlayerAction(gunReady, 'P1', gunOp.action);
  const gunFx = buildAttackFx(gunReady, afterGun, gunOp, 1000);
  assert.ok(gunFx);
  assert.equal(gunFx.weapon, 'gun');
  assert.equal(gunFx.primary.kind, 'object');
  assert.equal(gunFx.primary.slot, 0);
  assert.equal(gunFx.primary.damage, 1);
  assert.equal(gunFx.splash.length, 0);

  const gunSvg = renderAttackFx(gunFx, { localRole: 'P2', portrait: false, wobble: 1 });
  assert.ok(gunSvg.includes('class="fx-layer"'));
  assert.ok(gunSvg.includes('<animateMotion'));
  assert.ok(gunSvg.includes('>-1</text>'));

  const boardWithFx = renderBattlefieldSvg(afterGun, { localRole: 'P2', overlaySvg: gunSvg });
  assert.ok(boardWithFx.includes('class="fx-layer"') && boardWithFx.endsWith('</svg>'));

  // Reduced motion omits flying <animateMotion> while keeping static trail/impact
  const reducedSvg = renderAttackFx(gunFx, { localRole: 'P2', portrait: true, wobble: 1, reducedMotion: true });
  assert.ok(!reducedSvg.includes('<animateMotion'));
  assert.ok(reducedSvg.includes('>-1</text>'));

  // Expired elapsedMs returns empty string
  assert.equal(
    renderAttackFx(gunFx, { localRole: 'P2', portrait: false, wobble: 1, elapsedMs: attackFxDurationMs(gunFx) }),
    '',
  );

  // Bomb attack (3 dmg) destroys wall (1 HP left) and splashes 2 dmg onto shield (2 HP -> destroyed)
  const bombReady = await playRpsRound(afterGun, 'paper', 'rock');
  const bombOp = { type: 'action' as const, playerId: 'P1' as const, action: { type: 'attack' as const, attackerObjectId: bombId, targetObjectId: wallId } };
  const afterBomb = applyPlayerAction(bombReady, 'P1', bombOp.action);
  const bombFx = buildAttackFx(bombReady, afterBomb, bombOp, 2000);
  assert.ok(bombFx);
  assert.equal(bombFx.weapon, 'bomb');
  assert.equal(bombFx.primary.slot, 0);
  assert.equal(bombFx.primary.destroyed, true);
  assert.equal(bombFx.splash.length, 1);
  assert.equal(bombFx.splash[0].kind, 'object');
  assert.equal(bombFx.splash[0].slot, 1);
  assert.equal(bombFx.splash[0].damage, 2);
  assert.equal(bombFx.splash[0].destroyed, true);
  assert.equal(bombId, bombReady.players.P1.objects.find((o) => o.slot === 1)!.id);
  assert.equal(shieldId, bombReady.players.P2.objects.find((o) => o.slot === 1)!.id);

  const bombSvg = renderAttackFx(bombFx, { localRole: 'P2', portrait: true, wobble: 1 });
  assert.ok(bombSvg.includes('>-1</text>') && bombSvg.includes('>-2</text>'));
  assert.ok(bombSvg.includes('additive="sum"'));

  // Attacker and defender get the same animated FX through SyncController, with arcs kept in viewBox
  const bombAttackerSvg = renderAttackFx(bombFx, { localRole: 'P1', portrait: false, wobble: 1 });
  const bombDefenderSvg = renderAttackFx(bombFx, { localRole: 'P2', portrait: false, wobble: 1 });
  assert.equal(
    (bombAttackerSvg.match(/<animate/g) ?? []).length,
    (bombDefenderSvg.match(/<animate/g) ?? []).length,
  );
  assert.ok(bombAttackerSvg.includes('to="320"') && bombDefenderSvg.includes('to="-320"'));
  const arcY = Number(bombAttackerSvg.match(/Q[\d.]+ (-?[\d.]+)/)?.[1]);
  assert.ok(arcY >= 28, `Expected bomb arc control Y >= 28, got ${arcY}`);

  let prev1 = bombReady;
  let prev2 = bombReady;
  let fx1: ReturnType<typeof buildAttackFx> = null;
  let fx2: ReturnType<typeof buildAttackFx> = null;
  const outSync: WireMessage[] = [];
  const sync1 = new SyncController({
    initialState: bombReady,
    localRole: 'P1',
    localClientId: 'fx-p1',
    sendMessage: (m) => { outSync.push(m); },
    onStateChange: (ns, _h, op) => {
      if (op) fx1 = buildAttackFx(prev1, ns, op);
      prev1 = ns;
    },
  });
  const sync2 = new SyncController({
    initialState: bombReady,
    localRole: 'P2',
    localClientId: 'fx-p2',
    sendMessage: () => {},
    onStateChange: (ns, _h, op) => {
      if (op) fx2 = buildAttackFx(prev2, ns, op);
      prev2 = ns;
    },
  });
  await sync1.submitLocalOp(bombOp);
  for (const m of outSync) await sync2.handleIncomingMessage(m);
  assert.ok(fx1 && fx2);
  const view1 = renderMatch({
    state: sync1.getState(), role: 'P1', locale: 'en', selection: { mode: 'idle' },
    wobble: 1, portrait: false, committing: false, canRetryReveal: false, offline: false,
    attackFx: fx1,
  });
  const view2 = renderMatch({
    state: sync2.getState(), role: 'P2', locale: 'en', selection: { mode: 'idle' },
    wobble: 1, portrait: false, committing: false, canRetryReveal: false, offline: false,
    attackFx: fx2,
  });
  assert.ok(view1.includes('class="fx-layer"') && view2.includes('class="fx-layer"'));
  assert.equal((view1.match(/<animate/g) ?? []).length, (view2.match(/<animate/g) ?? []).length);

  // Direct hit on unbuilt castle still builds FX cleanly
  let unbuilt = createInitialGameState('room-fx-unbuilt');
  unbuilt = await buildCompleteCastle(unbuilt, 'P1');
  unbuilt = await winRoundAndAct(unbuilt, 'P1', { type: 'place_object', objectType: 'gun', slot: 0, seed: 33 });
  const uGunId = unbuilt.players.P1.objects[0].id;
  const uReady = await playRpsRound(unbuilt, 'paper', 'rock');
  const uOp = { type: 'action' as const, playerId: 'P1' as const, action: { type: 'attack' as const, attackerObjectId: uGunId } };
  const uAfter = applyPlayerAction(uReady, 'P1', uOp.action);
  const uFx = buildAttackFx(uReady, uAfter, uOp, 3000);
  assert.ok(uFx);
  assert.equal(uFx.primary.kind, 'castle');
  assert.equal(uFx.primary.destroyed, true);
  assert.ok(renderAttackFx(uFx, { localRole: 'P2', portrait: false, wobble: 1 }).includes('>-1</text>'));
});

test('regression: reconnected fresh peer recovers both rematch matchId sync and lower delta seq', async () => {
  // 1. Mid-game reconnect without rematch: P1 loses state (seq resets to 0) while P2 has higher maxRemoteDeltaSeq
  const roomId = 'wp-reconnect-01';
  const out1: WireMessage[] = [];
  const out2: WireMessage[] = [];
  const p1 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'p1-old',
    sendMessage: (m) => { out1.push(m); },
  });
  const p2 = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P2',
    localClientId: 'p2-live',
    sendMessage: (m) => { out2.push(m); },
  });
  const flush = async () => {
    while (out1.length || out2.length) {
      while (out1.length) await p2.handleIncomingMessage(out1.shift()!);
      while (out2.length) await p1.handleIncomingMessage(out2.shift()!);
    }
  };

  // Play through round 1 so P1 has sent multiple deltas (seq >= 2)
  const n1 = generateNonce(16);
  const n2 = generateNonce(16);
  await p1.submitLocalOp({
    type: 'rps_commit', playerId: 'P1', round: 1,
    commitHash: await computeCommitHash(roomId, 1, 'P1', 'paper', n1),
  });
  await flush();
  await p2.submitLocalOp({
    type: 'rps_commit', playerId: 'P2', round: 1,
    commitHash: await computeCommitHash(roomId, 1, 'P2', 'rock', n2),
  });
  await flush();
  await p1.submitLocalOp({ type: 'rps_reveal', playerId: 'P1', round: 1, move: 'paper', nonce: n1 });
  await flush();
  await p2.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round: 1, move: 'rock', nonce: n2 });
  await flush();
  await p1.submitLocalOp({ type: 'action', playerId: 'P1', action: { type: 'build_castle' } });
  await flush();
  assert.equal(p2.getState().round, 2);

  // P1 reconnects with a brand-new fresh SyncController (seq = 0, round = 1)
  const outFresh: WireMessage[] = [];
  const p1Fresh = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: 'P1',
    localClientId: 'p1-new',
    sendMessage: (m) => { outFresh.push(m); },
  });
  const flushFresh = async () => {
    while (outFresh.length || out2.length) {
      while (outFresh.length) await p2.handleIncomingMessage(outFresh.shift()!);
      while (out2.length) await p1Fresh.handleIncomingMessage(out2.shift()!);
    }
  };
  await p1Fresh.onPeerConnected();
  await p2.onPeerConnected();
  await flushFresh();
  assert.equal(p1Fresh.getState().round, 2);

  // P1 commits on round 2 with seq=1 (< P2's maxRemoteDeltaSeq=3) while P2 also commits concurrently
  const r2n1 = generateNonce(16);
  const r2n2 = generateNonce(16);
  await p1Fresh.submitLocalOp({
    type: 'rps_commit', playerId: 'P1', round: 2,
    commitHash: await computeCommitHash(roomId, 2, 'P1', 'scissors', r2n1),
  });
  await p2.submitLocalOp({
    type: 'rps_commit', playerId: 'P2', round: 2,
    commitHash: await computeCommitHash(roomId, 2, 'P2', 'paper', r2n2),
  });
  await flushFresh();
  assert.equal(p2.getState().phase, 'rps_reveal');
  assert.equal(p1Fresh.getState().phase, 'rps_reveal');

  // 2. Rematch reconnect: fresh tab commits on round 1 before matchId sync_state arrives
  const pair = await finishedPair();
  await pair.p1.respondToRematch('request');
  await pair.drain();
  await pair.p2.respondToRematch('accept');
  await pair.drain();
  const matchId = (await pair.p2.createHelloMessage()).matchId;
  assert.ok(matchId);

  const outRejoin: WireMessage[] = [];
  const p1Rejoin = new SyncController({
    initialState: createInitialGameState('room-rematch'),
    localRole: 'P1',
    localClientId: 'p1-rejoin',
    sendMessage: (m) => { outRejoin.push(m); },
  });
  // P1 prematurely commits on fresh round 1 before receiving P2's matchId sync_state
  const earlyCommit = await computeCommitHash('room-rematch', 1, 'P1', 'rock', generateNonce(16));
  await p1Rejoin.submitLocalOp({ type: 'rps_commit', playerId: 'P1', round: 1, commitHash: earlyCommit });
  assert.ok(p1Rejoin.getState().commits.P1);

  while (outRejoin.length || pair.out2.length) {
    while (outRejoin.length) await pair.p2.handleIncomingMessage(outRejoin.shift()!);
    while (pair.out2.length) await p1Rejoin.handleIncomingMessage(pair.out2.shift()!);
  }
  assert.equal((await p1Rejoin.createHelloMessage()).matchId, matchId);
  assert.equal(p1Rejoin.getState().commits.P1, null);
});

test('RPS picks survive overlapping commits, delayed sends and reloads, and respect the deadline', async () => {
  await import('./rps.check.ts');
});

test('MQTT presence survives individual broker failures and repeated reconnects', async () => {
  await import('./mqtt.check.ts');
});

test('public admission selects one guest and accepted rematches survive a disconnect', async () => {
  await import('./sync.check.ts');
});

test('practice bot acts as an in-process second peer over commit-reveal sync', async () => {
  await import('./bot.check.ts');
  await import('./botSession.check.ts');
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

let passed = 0;
for (const tc of tests) {
  await tc.fn();
  passed += 1;
  console.log(`PASS ${tc.name}`);
}
console.log(`\nAll ${passed}/${tests.length} M1+M2+M3 checks passed.`);
