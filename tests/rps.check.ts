import * as assert from 'node:assert/strict';
import { computeCommitHash } from '../src/game/crypto.ts';
import { SyncController } from '../src/net/sync.ts';
import type { WireMessage } from '../src/net/types.ts';
import { handleRpsPick, maybeAutoReveal } from '../src/ui/rpsActions.ts';
import { createRoomSession, type RoomSession } from '../src/ui/session.ts';
import { loadPendingRps } from '../src/ui/storage.ts';
import { RPS_PICK_TIMEOUT_MS, syncSessionTimers } from '../src/ui/timers.ts';

const noop = () => {};
const deps = {
  isActive: () => true,
  onRender: noop,
  onClearError: noop,
  onError: (code: string) => assert.fail(code),
};

async function createSession(roomId: string) {
  const reveals: Promise<void>[] = [];
  const session = await createRoomSession({
    ...deps, roomId, roomSecret: 'test-room-secret', forcedRole: 'P1', freshHost: true,
    webrtcTimeoutDraft: '', mqttBrokersDraft: '', mqttConnectTimeoutMs: 500, tipCount: 1,
    onAutoReveal: (s) => reveals.push(maybeAutoReveal(s, deps)),
    onResetSelection: noop, onAttackFx: noop, onMatchReset: noop,
    onPeerJoinedRoom: noop, onLastError: noop,
  });
  session.started = true;
  session.transportStatus = 'connected_webrtc';
  session.greetedPeers.add('peer');
  session.network.send = async () => {};
  return { session, reveals };
}

async function peerPicksRock(session: RoomSession) {
  const messages: WireMessage[] = [];
  const peer = new SyncController({
    initialState: session.sync.getState(), localRole: 'P2',
    sendMessage: (message) => { messages.push(message); },
  });
  const round = peer.getState().round;
  const nonce = '0123456789abcdef';
  const commitHash = await computeCommitHash(session.roomId, round, 'P2', 'rock', nonce);
  await peer.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round, commitHash });
  return {
    peer, commit: messages[0],
    async reveal() {
      await peer.submitLocalOp({ type: 'rps_reveal', playerId: 'P2', round, move: 'rock', nonce });
      await session.sync.handleIncomingMessage(messages[1]);
    },
  };
}

// The peer's commit is applied while our pick is still hashing.
{
  const { session, reveals } = await createSession('concurrent');
  const { commit } = await peerPicksRock(session);
  await Promise.all([
    session.sync.handleIncomingMessage(commit),
    handleRpsPick(session, 'paper', deps),
  ]);
  await Promise.all(reveals);
  assert.equal(session.sync.getState().reveals.P1?.move, 'paper');
}

// MQTT can finish sending round one's reveal after round two has already begun.
{
  const { session, reveals } = await createSession('delayed');
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  session.network.send = async (message) => {
    if (message.type === 'delta' && message.op.type === 'rps_reveal' && message.op.round === 1) {
      await delayed;
    }
  };
  await handleRpsPick(session, 'rock', deps);
  const first = await peerPicksRock(session);
  await session.sync.handleIncomingMessage(first.commit);
  await first.reveal();
  assert.equal(session.sync.getState().round, 2);
  await handleRpsPick(session, 'paper', deps);
  const second = await peerPicksRock(session);
  await session.sync.handleIncomingMessage(second.commit);
  await session.sync.getStateHash(); // Drain queued state changes without waiting for delivery.
  assert.equal(session.sync.getState().reveals.P1?.move, 'paper');
  release();
  await Promise.all(reveals);
  assert.equal(session.pendingRps?.round, 2);
}

// A suspended tab may process a click before the expired countdown's next tick.
{
  const { session } = await createSession('expired');
  const { commit } = await peerPicksRock(session);
  await session.sync.handleIncomingMessage(commit);
  syncSessionTimers(session, 1, Date.now() - RPS_PICK_TIMEOUT_MS);
  await handleRpsPick(session, 'paper', deps);
  assert.equal(session.sync.getState().history.at(-1)?.kind, 'rps_forfeit');
  assert.equal(session.pendingRps, null);
}

// A failed reveal send must be recoverable after reloading from the peer's state.
{
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: new URL('https://example.test/'), history: { replaceState: noop },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  } });
  try {
    const { session, reveals } = await createSession('reload');
    await handleRpsPick(session, 'paper', deps);
    const { peer, commit, reveal } = await peerPicksRock(session);
    session.network.send = async () => { throw new Error('offline'); };
    await session.sync.handleIncomingMessage(commit);
    await Promise.all(reveals);
    assert.equal(loadPendingRps(session.roomId, 'P1', 1)?.move, 'paper');
    await reveal();
    assert.equal(session.sync.getState().phase, 'action');
    assert.equal(peer.getState().phase, 'rps_reveal');
    const fresh = await createSession(session.roomId);
    await fresh.session.sync.handleIncomingMessage({
      type: 'sync_state', sender: 'P2', clientId: peer.getClientId(),
      state: peer.getState(), stateHash: await peer.getStateHash(),
    });
    await Promise.all(fresh.reveals);
    assert.equal(fresh.session.sync.getState().reveals.P1?.move, 'paper');
    assert.equal(fresh.session.sync.getState().phase, 'action');
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}
