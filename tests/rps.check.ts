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

    // A reloaded session receiving hello before sync_state must stay gated so
    // an early pick cannot overwrite the saved nonce and trigger CommitTamperError.
    const gated = await createSession('reload-gated');
    const { peer: peer2, commit: commit2 } = await peerPicksRock(gated.session);
    await handleRpsPick(gated.session, 'scissors', deps);
    const savedBeforeReload = loadPendingRps(gated.session.roomId, 'P1', 1);
    assert.equal(savedBeforeReload?.move, 'scissors');
    await peer2.handleIncomingMessage(commit2);
    await peer2.handleIncomingMessage({
      type: 'sync_state', sender: 'P1', clientId: gated.session.sync.getClientId(),
      state: gated.session.sync.getState(), stateHash: await gated.session.sync.getStateHash(),
    });
    const peerHelloAhead = await peer2.createHelloMessage();
    const wireHandlers: Array<(msg: WireMessage, peerId: string) => void> = [];
    const wireJoins: Array<(peerId: string) => void> = [];
    const wireReveals: Promise<void>[] = [];
    const reloadWire = await createRoomSession({
      ...deps, roomId: gated.session.roomId, roomSecret: 'test-room-secret', forcedRole: 'P1', freshHost: false,
      webrtcTimeoutDraft: '', mqttBrokersDraft: '', mqttConnectTimeoutMs: 500, tipCount: 1,
      transportFactories: {
        createWebRtcTransport: async () => ({
          kind: 'webrtc',
          send: async () => {},
          onMessage: (h) => { wireHandlers.push(h); },
          onPeerJoin: (h) => { wireJoins.push(h); }, onPeerLeave: noop, onError: noop,
          disconnect: async () => {},
        }),
      },
      onAutoReveal: (s) => { wireReveals.push(maybeAutoReveal(s, deps)); },
      onResetSelection: noop, onAttackFx: noop, onMatchReset: noop,
      onPeerJoinedRoom: noop, onLastError: noop,
    });
    try {
      await reloadWire.network.connect();
      wireJoins[0]('peer-2');
      wireHandlers[0](peerHelloAhead, 'peer-2');
      await reloadWire.sync.getStateHash();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(reloadWire.started, false, 'Must wait for sync_state before starting match on reload');
      assert.equal(reloadWire.syncReconciling, true);
      // Attempting a pick while awaiting sync must not overwrite the saved nonce.
      await handleRpsPick(reloadWire, 'rock', deps);
      assert.equal(loadPendingRps(reloadWire.roomId, 'P1', 1)?.nonce, savedBeforeReload?.nonce);
      // Deliver sync_state; session unlocks and auto-reveals the original move.
      wireHandlers[0]({
        type: 'sync_state', sender: 'P2', clientId: peer2.getClientId(),
        state: peer2.getState(), stateHash: await peer2.getStateHash(),
      }, 'peer-2');
      await reloadWire.sync.getStateHash();
      await new Promise((r) => setTimeout(r, 0));
      await Promise.all(wireReveals);
      assert.equal(reloadWire.started, true);
      assert.equal(reloadWire.syncReconciling, false);
      assert.equal(reloadWire.sync.getState().reveals.P1?.move, 'scissors');
    } finally {
      await reloadWire.network.disconnect();
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}
