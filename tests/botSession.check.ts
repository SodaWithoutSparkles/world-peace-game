import * as assert from 'node:assert/strict';

import { BOT_DIFFICULTIES } from '../src/bot/bot.ts';
import type { GameState, PlayerAction, RpsMove } from '../src/game/types.ts';
import { createBotMatch, type BotMatch } from '../src/ui/botMatch.ts';
import { handleRpsPick, maybeAutoReveal } from '../src/ui/rpsActions.ts';
import { createRoomSession, type RoomSession } from '../src/ui/session.ts';

const noop = () => {};
const deps = {
  isActive: () => true,
  onRender: noop,
  onClearError: noop,
  onError: (code: string) => assert.fail(code),
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, message: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(`${message} (timed out after ${timeoutMs}ms)`);
}

async function createHumanSession(roomId: string, match: BotMatch) {
  const reveals: Promise<void>[] = [];
  const snapshots: GameState[] = [];
  const session = await createRoomSession({
    ...deps,
    roomId,
    roomSecret: 'test-room-secret',
    forcedRole: 'P1',
    freshHost: true,
    transportFactories: match.transportFactories,
    webrtcTimeoutDraft: '',
    mqttBrokersDraft: '',
    mqttConnectTimeoutMs: 500,
    tipCount: 1,
    onAutoReveal: (s) => {
      reveals.push(maybeAutoReveal(s, deps));
      snapshots.push(s.sync.getState());
    },
    onResetSelection: noop,
    onAttackFx: noop,
    onMatchReset: noop,
    onPeerJoinedRoom: noop,
    onLastError: noop,
  });
  return { session, reveals, snapshots };
}

function simpleLegalAction(state: GameState): PlayerAction {
  const me = state.players.P1;
  if (me.castle.charsBuilt < 4) {
    return { type: 'build_castle' };
  }
  const attacker = me.objects.find((obj) => obj.type === 'gun' || obj.type === 'bomb');
  if (attacker) {
    return { type: 'attack', attackerObjectId: attacker.id };
  }
  const usedSlots = new Set(me.objects.map((obj) => obj.slot));
  for (let slot = 0; slot < 6; slot += 1) {
    if (!usedSlots.has(slot)) {
      return { type: 'place_object', objectType: 'gun', slot, seed: 1 };
    }
  }
  const upgradable = me.objects.find((obj) => obj.level < 3);
  if (upgradable) {
    return { type: 'upgrade_object', objectId: upgradable.id };
  }
  assert.fail('No legal P1 action available');
}

async function driveHuman(
  session: RoomSession,
  moveForRound: (round: number) => RpsMove,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = session.sync.getState();
    if (state.status === 'finished') return;
    if (Date.now() >= deadline) {
      assert.fail(
        `match did not finish within ${timeoutMs}ms (round ${state.round}, phase ${state.phase}, history ${state.history.length})`,
      );
    }
    let acted = false;
    if (
      state.phase === 'rps_commit' &&
      state.commits.P1 === null &&
      !session.commitInFlight &&
      !session.syncReconciling
    ) {
      await handleRpsPick(session, moveForRound(state.round), deps);
      acted = true;
    } else if (state.phase === 'action' && state.pendingActionPlayer === 'P1') {
      await session.sync.submitLocalOp({
        type: 'action',
        playerId: 'P1',
        action: simpleLegalAction(state),
      });
      acted = true;
    }
    if (!acted) await sleep(5);
  }
}

function validateSnapshots(snapshots: GameState[]): void {
  assert.ok(snapshots.length > 0, 'expected at least one state snapshot');
  const phaseOrder: Record<GameState['phase'], number> = {
    rps_commit: 0,
    rps_reveal: 1,
    action: 2,
    finished: 3,
  };
  for (let i = 0; i < snapshots.length; i += 1) {
    const state = snapshots[i];
    if (state.phase === 'rps_commit') {
      assert.equal(state.status, 'playing');
      assert.equal(state.reveals.P1, null);
      assert.equal(state.reveals.P2, null);
      assert.ok(!(state.commits.P1 !== null && state.commits.P2 !== null));
    } else if (state.phase === 'rps_reveal') {
      assert.equal(state.status, 'playing');
      assert.ok(state.commits.P1 !== null && state.commits.P2 !== null);
      assert.ok(!(state.reveals.P1 !== null && state.reveals.P2 !== null));
    } else if (state.phase === 'action') {
      assert.equal(state.status, 'playing');
      assert.ok(state.pendingActionPlayer === 'P1' || state.pendingActionPlayer === 'P2');
      assert.ok(state.reveals.P1 !== null && state.reveals.P2 !== null);
    } else {
      assert.equal(state.phase, 'finished');
      assert.equal(state.status, 'finished');
      assert.ok(state.winner === 'P1' || state.winner === 'P2');
      assert.equal(state.pendingActionPlayer, null);
    }
    if (i === 0) continue;
    const prev = snapshots[i - 1];
    assert.ok(state.round >= prev.round, 'round must not decrease');
    if (prev.phase === 'finished') {
      assert.equal(state.phase, 'finished', 'finished is terminal');
    }
    if (state.round === prev.round) {
      assert.ok(
        phaseOrder[state.phase] >= phaseOrder[prev.phase],
        `phase must not regress within round ${state.round} (${prev.phase} -> ${state.phase})`,
      );
    } else {
      assert.equal(state.round, prev.round + 1, 'round advances by one');
      if (state.phase !== 'finished') {
        assert.equal(state.phase, 'rps_commit', 'new round starts at rps_commit');
        assert.equal(state.commits.P1, null);
        assert.equal(state.commits.P2, null);
      }
    }
  }
}

let completed: { match: BotMatch; session: RoomSession; reveals: Promise<void>[] } | null = null;

// 1. Full match vs medium bot over the real SyncController loopback.
{
  const roomId = 'bot-session-full';
  const match = await createBotMatch(roomId, {
    difficulty: 'medium',
    delayMs: () => 0,
    rng: mulberry32(101),
  });
  const { session, reveals, snapshots } = await createHumanSession(roomId, match);
  try {
    await match.start(session);
    assert.equal(session.started, true, 'session should start after bot handshake');
    assert.equal(session.greetedPeers.size, 1, 'exactly the bot peer should be greeted');
    assert.ok(session.greetedPeers.has('bot-peer'), 'bot peer id should be greeted');
    assert.equal(session.transportStatus, 'connected_webrtc');
    assert.equal(session.syncReconciling, false);

    const cycle: RpsMove[] = ['rock', 'paper', 'scissors'];
    await driveHuman(session, (round) => cycle[(round - 1) % cycle.length], 10_000);
    await Promise.allSettled(reveals);

    const finalState = session.sync.getState();
    assert.equal(finalState.status, 'finished');
    assert.equal(finalState.phase, 'finished');
    assert.ok(finalState.winner === 'P1' || finalState.winner === 'P2', 'winner should exist');
    assert.ok(finalState.actionCount > 0, 'match should include actions');

    const rpsEvents = finalState.history.filter(
      (event) => event.kind === 'rps_win' || event.kind === 'rps_tie',
    );
    assert.ok(rpsEvents.length > 0, 'history should contain RPS outcomes');
    for (const event of rpsEvents) {
      assert.ok(event.moves, 'RPS event should record both moves');
      const p2Move = event.moves.P2;
      assert.ok(p2Move === 'rock' || p2Move === 'paper' || p2Move === 'scissors');
    }
    const botActions = finalState.history.filter(
      (event) =>
        event.actor === 'P2' &&
        (event.kind === 'build_castle' ||
          event.kind === 'place_object' ||
          event.kind === 'upgrade_object' ||
          event.kind === 'attack'),
    );
    assert.ok(botActions.length > 0, 'bot should have performed at least one action');

    validateSnapshots(snapshots);
    completed = { match, session, reveals };
  } catch (error) {
    match.stop();
    await session.network.disconnect().catch(noop);
    throw error;
  }
}

// 2. All difficulties finish quickly with zero think delays; human always plays rock.
{
  let index = 0;
  for (const difficulty of BOT_DIFFICULTIES) {
    const roomId = `bot-session-${difficulty}`;
    const match = await createBotMatch(roomId, {
      difficulty,
      delayMs: () => 0,
      rng: mulberry32(500 + index),
    });
    const { session, reveals } = await createHumanSession(roomId, match);
    try {
      await match.start(session);
      await driveHuman(session, () => 'rock', 10_000);
      await Promise.allSettled(reveals);
      const state = session.sync.getState();
      assert.equal(state.status, 'finished', `${difficulty}: match should finish`);
      assert.ok(state.winner === 'P1' || state.winner === 'P2', `${difficulty}: winner should exist`);
    } finally {
      match.stop();
      await session.network.disconnect().catch(noop);
    }
    index += 1;
  }
}

// 3. Rematch: human requests, bot auto-accepts and starts the new match.
{
  assert.ok(completed, 'needs a finished match from test 1');
  const { match, session, reveals } = completed;
  try {
    assert.equal(session.sync.getState().status, 'finished');
    await session.sync.respondToRematch('request');
    await waitFor(
      () => {
        const state = session.sync.getState();
        return (
          state.status === 'playing' &&
          state.round === 1 &&
          state.actionCount === 0 &&
          state.phase === 'rps_commit'
        );
      },
      3_000,
      'rematch should reset the board to a fresh round 1',
    );
    await waitFor(
      () => session.sync.getState().commits.P2 !== null,
      3_000,
      'bot should commit in the rematch',
    );
    await Promise.allSettled(reveals);
  } finally {
    match.stop();
    await session.network.disconnect().catch(noop);
    completed = null;
  }
}

// 4. stop() cancels pending bot work and teardown stays safe.
{
  const roomId = 'bot-session-stop';
  const match = await createBotMatch(roomId, {
    difficulty: 'easy',
    delayMs: () => 0,
    rng: mulberry32(303),
  });
  const { session, reveals } = await createHumanSession(roomId, match);
  await match.start(session);
  match.stop();
  const botStateBefore = JSON.stringify(match.getBotState());
  const botSeqBefore = match.getBotSeq();
  const humanStateBefore = JSON.stringify(session.sync.getState());
  await sleep(40);
  assert.equal(JSON.stringify(match.getBotState()), botStateBefore, 'bot state must not change after stop');
  assert.equal(match.getBotSeq(), botSeqBefore, 'bot seq must not change after stop');
  assert.equal(JSON.stringify(session.sync.getState()), humanStateBefore, 'no bot ops after stop');
  match.stop();
  await session.network.disconnect();
  await Promise.allSettled(reveals);
}

// 5. Handshake timeout: start() rejects, tears down, and never arms the driver.
{
  const match = await createBotMatch('bot-session-timeout', {
    difficulty: 'easy',
    delayMs: () => 0,
    rng: mulberry32(404),
  });
  const brokenSession = {
    network: { connect: async () => {} },
    started: false,
    greetedPeers: new Set<string>(),
    syncReconciling: false,
    transportStatus: 'connecting',
  } as unknown as RoomSession;

  const startedAt = Date.now();
  await assert.rejects(() => match.start(brokenSession), /Bot handshake timed out/);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 1500 && elapsed < 3000, `handshake timeout took ${elapsed}ms, expected ~2s`);

  const stateBefore = JSON.stringify(match.getBotState());
  const seqBefore = match.getBotSeq();
  await sleep(80);
  assert.equal(JSON.stringify(match.getBotState()), stateBefore, 'no bot ops after failed handshake');
  assert.equal(match.getBotSeq(), seqBefore, 'no bot seq changes after failed handshake');
  match.stop();
  match.stop();
}

console.log('PASS botSession checks');
