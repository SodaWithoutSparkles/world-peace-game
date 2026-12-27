import assert from 'node:assert/strict';
import { applyGameOp, createInitialGameState } from '../src/game/engine.ts';
import type { PlayerId } from '../src/game/types.ts';
import { SyncController } from '../src/net/sync.ts';
import type { WireMessage } from '../src/net/types.ts';

const roomId = 'wp-public-admission';
function peer(id: string, role: PlayerId, strict = true, storedPeerClientId?: string) {
  const out: WireMessage[] = [];
  const sync = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: role,
    localClientId: id,
    strictPeerLock: strict,
    storedPeerClientId,
    sendMessage: msg => { out.push(msg); },
  });
  return { sync, out };
}

// Two lobby guests discover one another before the host selects a guest.
const host = peer('host', 'P1');
const a = peer('a', 'P2');
const b = peer('b', 'P2');
const helloA = await a.sync.createHelloMessage();
const helloB = await b.sync.createHelloMessage();
const unexpected = () => assert.fail('Unexpected peer admission');
await a.sync.handleIncomingMessage(helloB, unexpected);
await b.sync.handleIncomingMessage(helloA, unexpected);
await a.sync.handleIncomingMessage(await host.sync.createHelloMessage(), unexpected);
assert.equal(a.sync.getLocalRole(), 'P2');
assert.equal(a.sync.getPeerClientId(), null);
assert.equal(b.sync.getPeerClientId(), null);

// MQTT standby promotion replays the entire batch without awaiting each handler.
await b.sync.submitLocalOp({ type: 'rps_commit', playerId: 'P2', round: 1, commitHash: 'b'.repeat(64) });
await host.sync.handleIncomingMessage(b.out[0]);
assert.equal(host.sync.getState().commits.P2, null);
let admissions = 0;
const admitted = () => { admissions++; };
await Promise.all([
  host.sync.handleIncomingMessage(helloA, admitted),
  host.sync.handleIncomingMessage(helloB, unexpected),
  host.sync.handleIncomingMessage(b.out[0]),
]);
assert.equal(host.sync.getPeerClientId(), 'a');
assert.equal(host.sync.getState().commits.P2, null);
const confirmation = host.out[0];
assert.ok(confirmation.type === 'hello' && confirmation.selectedGuestId === 'a');
await a.sync.handleIncomingMessage(confirmation, admitted);
await b.sync.handleIncomingMessage(confirmation, unexpected);
assert.equal(admissions, 2);
assert.equal(a.sync.getPeerClientId(), 'host');
assert.equal(b.sync.getPeerClientId(), null);

const reloaded = peer('host', 'P1', true, 'a');
await reloaded.sync.handleIncomingMessage(helloB, unexpected);
await reloaded.sync.handleIncomingMessage(helloA, admitted);
assert.equal(reloaded.sync.getPeerClientId(), 'a');
assert.equal(admissions, 3);

// A direct invite can predate the host publishing the room.
const invitee = peer('direct', 'P2', false);
const published = peer('publisher', 'P1', false);
published.sync.enableStrictPeerLock();
await published.sync.handleIncomingMessage(await invitee.sync.createHelloMessage());
await invitee.sync.handleIncomingMessage(published.out[0], admitted);
assert.equal(invitee.sync.getPeerClientId(), 'publisher');
assert.equal(admissions, 4);

// Only the refreshed tab sees a transport join when MQTT still considers the
// previous connection present. Its hello must get a single bounded response.
for (const strict of [false, true]) {
  const existing = peer('existing', strict ? 'P2' : 'P1', strict, 'refreshed');
  const refreshed = peer('refreshed', strict ? 'P1' : 'P2', strict, 'existing');
  await refreshed.sync.onPeerConnected();
  await existing.sync.handleIncomingMessage(refreshed.out.shift());
  assert.equal(existing.out.length, 1);
  let online = false;
  await refreshed.sync.handleIncomingMessage(existing.out.shift(), () => { online = true; });
  assert.ok(online);
  if (refreshed.out.length) await existing.sync.handleIncomingMessage(refreshed.out.shift());
  assert.equal(existing.out.length + refreshed.out.length, 0);
}

// A disconnect drops the first board after acceptance. Both controllers
// clear their offer UI and exchange fresh hellos when the transport recovers.
let finished = createInitialGameState('wp-recover-rematch');
for (let round = 1; round <= 6; round++) {
  finished = await applyGameOp(finished, {
    type: 'rps_commit', playerId: 'P1', round, commitHash: 'a'.repeat(64),
  });
  finished = await applyGameOp(finished, { type: 'rps_forfeit', playerId: 'P2', round });
  finished = await applyGameOp(finished, {
    type: 'action', playerId: 'P1',
    action: round <= 4 ? { type: 'build_castle' }
      : round === 5 ? { type: 'place_object', objectType: 'gun', slot: 0, seed: 1 }
        : { type: 'attack', attackerObjectId: finished.players.P1.objects[0].id },
  });
}
assert.equal(finished.status, 'finished');
const bus: WireMessage[] = [];
const sendMessage = (msg: WireMessage) => { bus.push(msg); };
const p1 = new SyncController({ initialState: finished, localRole: 'P1', sendMessage });
const p2 = new SyncController({ initialState: finished, localRole: 'P2', sendMessage });
await p1.respondToRematch('request');
await p2.handleIncomingMessage(bus.shift());
await p2.respondToRematch('accept');
await p1.handleIncomingMessage(bus.shift());
const dropped = bus.shift();
assert.ok(dropped?.type === 'sync_state' && dropped.matchId);
p1.clearRematch();
p2.clearRematch();
p2.clearRematch(); // Both peer leave and transport restart clear the UI.
await p2.handleIncomingMessage({ ...dropped, matchId: 'f'.repeat(32) });
assert.equal(p2.getState().status, 'finished');
await p1.onPeerConnected();
await p2.onPeerConnected();
for (let i = 0; bus.length && i < 20; i++) {
  const message = bus.shift()!;
  await (message.sender === 'P1' ? p2 : p1).handleIncomingMessage(message);
}
assert.equal(bus.length, 0);
assert.equal(p2.getState().status, 'playing');
assert.equal((await p2.createHelloMessage()).matchId, dropped.matchId);
assert.equal(await p1.getStateHash(), await p2.getStateHash());
