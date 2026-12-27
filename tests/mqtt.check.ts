import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import type { MqttClient } from 'mqtt';
import { createMqttTransport } from '../src/net/mqttTransport.ts';
import { decryptRoomMessage, encryptRoomMessage, mqttTopicForRoom } from '../src/net/roomCrypto.ts';

const roomId = 'mqtt-presence';
const secret = 'test-secret';
const topic = await mqttTopicForRoom(roomId);
const peer = { clientId: 'peer', connectionId: 'tab-1' };

async function packet(type: string, extra = {}): Promise<string> {
  return JSON.stringify(await encryptRoomMessage(roomId, secret, { ...peer, type, ...extra }));
}

class FakeBroker extends EventEmitter {
  connected = true;

  publish(_topic: string, payload: string): void {
    this.emit('published', payload);
  }

  subscribe(_topic: string, _options: unknown, ready: () => void): void {
    ready();
  }

  end(_force: boolean, done: () => void): void {
    done();
  }

  async deliver(payload: string): Promise<void> {
    await Promise.all(this.listeners('message').map((fn) => fn(topic, Buffer.from(payload))));
  }
}

const a = new FakeBroker();
const b = new FakeBroker();
const firstAnnouncement = once(a, 'published');
const transport = await createMqttTransport(
  { roomId, roomSecret: secret, clientId: 'self', brokers: ['a', 'b'], connectAll: true },
  async (url) => (url === 'a' ? a : b) as unknown as MqttClient,
);
const events: string[] = [];
transport.onPeerJoin((id) => events.push('join ' + id));
transport.onPeerLeave((id) => events.push('leave ' + id));
transport.onMessage((msg) => events.push(msg.type));

try {
  await firstAnnouncement;
  const will = await packet('leave');
  const cycle = ['join peer', 'leave peer'];
  for (let i = 0; i < 2; i++) {
    await a.deliver(await packet('join', { reply: true }));
    await a.deliver(will);
    await a.deliver(will);
  }
  assert.deepEqual(events, [...cycle, ...cycle], 'A reused will must fire once per departure');

  events.length = 0;
  const join = await packet('join', { reply: true });
  const hello = await packet('hello', { sender: 'P2', round: 1, stateHash: 'hash' });
  await Promise.all([a.deliver(join), b.deliver(join)]);
  await Promise.all([a.deliver(hello), b.deliver(hello)]);
  await a.deliver(will);
  assert.deepEqual(events, ['join peer', 'hello'], 'One live route remains and the game receives one copy');
  await b.deliver(will);
  assert.deepEqual(events, ['join peer', 'hello', 'leave peer']);

  events.length = 0;
  const replacement = await packet('join', { reply: true, connectionId: 'tab-2' });
  await a.deliver(replacement);
  await a.deliver(will);
  assert.deepEqual(events, ['join peer'], 'A stale will must not remove a replacement tab');
  await b.deliver(replacement);
  a.connected = false;
  a.emit('close');
  assert.deepEqual(events, ['join peer']);

  const announcement = once(a, 'published', { signal: AbortSignal.timeout(2000) });
  a.connected = true;
  a.emit('connect');
  const [payload] = await announcement;
  const presence = await decryptRoomMessage<{ type: string; reply: boolean }>(roomId, secret, JSON.parse(payload));
  assert.equal(presence.type, 'join');
  assert.equal(presence.reply, false, 'Reannounce on reconnect even while another broker is live');
  await b.deliver(await packet('leave', { connectionId: 'tab-2' }));
  assert.deepEqual(events, cycle, 'An already closed local socket cannot keep the peer online');

  // MQTT.js does not wait for the message listener before acknowledging a packet.
  events.length = 0;
  await a.deliver(join);
  const lastMove = a.deliver(await packet('delta', { sender: 'P2', seq: 1 }));
  a.connected = false;
  a.emit('close');
  await lastMove;
  assert.deepEqual(events, ['join peer', 'delta', 'leave peer']);
  a.connected = true;
  await a.deliver(replacement);
  assert.deepEqual(events, ['join peer', 'delta', 'leave peer', 'join peer']);
} finally {
  await transport.disconnect();
}
