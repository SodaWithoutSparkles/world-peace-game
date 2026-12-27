import { connect, type MqttClient } from 'mqtt';
import {
  decryptRoomMessage,
  encryptRoomMessage,
  mqttTopicForRoom,
} from './roomCrypto.ts';
import {
  DEFAULT_MQTT_BROKERS,
  DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
  type MqttTransportOptions,
  type TransportAdapter,
  type WireMessage,
} from './types.ts';

function connectToBroker(
  brokerUrl: string,
  topic: string,
  connectTimeoutMs: number,
  clientId?: string,
  leavePayload?: string,
): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const client = connect(brokerUrl, {
      clean: true,
      connectTimeout: connectTimeoutMs,
      reconnectPeriod: 0,
      clientId: clientId ? `wp-${clientId.slice(0, 12)}` : undefined,
      will: leavePayload ? { topic, payload: leavePayload, qos: 1, retain: false } : undefined,
    });

    const cleanupListeners = (): void => {
      client.removeListener('connect', onConnect);
      client.removeListener('error', onError);
      client.removeListener('close', onClose);
    };

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      cleanupListeners();
      try {
        client.end(true);
      } catch {
        // Ignore cleanup errors on failed connection attempt.
      }
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`MQTT connect timeout after ${connectTimeoutMs}ms (${brokerUrl})`));
    }, connectTimeoutMs);

    const onError = (err: Error): void => {
      fail(err instanceof Error ? err : new Error(String(err)));
    };

    const onClose = (): void => {
      fail(new Error(`MQTT connection closed before ready (${brokerUrl})`));
    };

    const onConnect = (): void => {
      client.subscribe(topic, { qos: 1 }, (subErr) => {
        if (subErr) {
          fail(subErr instanceof Error ? subErr : new Error(String(subErr)));
          return;
        }
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        resolve(client);
      });
    };

    client.on('connect', onConnect);
    client.on('error', onError);
    client.on('close', onClose);
  });
}

export async function createMqttTransport(
  options: MqttTransportOptions,
): Promise<TransportAdapter> {
  const brokers = options.brokers && options.brokers.length > 0
    ? options.brokers
    : DEFAULT_MQTT_BROKERS;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS;
  const topic = await mqttTopicForRoom(options.roomId);
  // Scope the broker's departure notice to this connection. A late will from
  // a refreshed tab must not remove the replacement connection.
  const connectionId = globalThis.crypto.randomUUID();
  const leavePayload = options.clientId && JSON.stringify(await encryptRoomMessage(
    options.roomId, options.roomSecret, { type: 'leave', clientId: options.clientId, connectionId },
  ));

  let client: MqttClient | null = null;
  const errors: string[] = [];

  for (let i = 0; i < brokers.length; i += 1) {
    const brokerUrl = brokers[i];
    try {
      client = await connectToBroker(
        brokerUrl,
        topic,
        connectTimeoutMs,
        options.clientId,
        leavePayload,
      );
      break;
    } catch (err) {
      errors.push(`${brokerUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!client) {
    throw new Error(`All MQTT brokers failed: ${errors.join('; ')}`);
  }

  const activeClient = client;
  const messageHandlers = new Set<(message: WireMessage, peerId: string) => void>();
  const peerJoinHandlers = new Set<(peerId: string) => void>();
  const peerLeaveHandlers = new Set<(peerId: string) => void>();
  const errorHandlers = new Set<(error: Error) => void>();
  const textEncoder = new TextEncoder();
  const seenPeers = new Map<string, string | undefined>();
  const seenEnvelopes = new Set<string>();
  const MAX_ENVELOPE_BYTES = 65_536;
  const MAX_SEEN_ENVELOPES = 500;
  let disconnected = false;

  activeClient.on('message', (incomingTopic, payload) => {
    if (disconnected || incomingTopic !== topic) {
      return;
    }
    const byteLength = typeof payload === 'string'
      ? textEncoder.encode(payload).byteLength
      : payload.byteLength;
    if (byteLength === 0 || byteLength > MAX_ENVELOPE_BYTES) {
      return;
    }
    const text = typeof payload === 'string' ? payload : payload.toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const env = parsed as Record<string, unknown>;
      if (typeof env.iv === 'string' && typeof env.ct === 'string') {
        const key = `${env.iv}:${env.ct}`;
        if (seenEnvelopes.has(key)) {
          return;
        }
        seenEnvelopes.add(key);
        if (seenEnvelopes.size > MAX_SEEN_ENVELOPES) {
          const oldest = seenEnvelopes.values().next().value;
          if (oldest !== undefined) seenEnvelopes.delete(oldest);
        }
      }
    }
    type Payload = (WireMessage | { type: 'leave'; clientId: string }) & { connectionId?: string };
    void decryptRoomMessage<Payload>(options.roomId, options.roomSecret, parsed)
      .then((msg) => {
        if (disconnected) {
          return;
        }
        if (typeof msg !== 'object' || msg === null || typeof msg.clientId !== 'string') {
          return;
        }
        if (options.clientId && msg.clientId === options.clientId) {
          return;
        }
        if (msg.type === 'leave') {
          if (seenPeers.get(msg.clientId) === msg.connectionId && seenPeers.delete(msg.clientId)) {
            for (const handler of peerLeaveHandlers) handler(msg.clientId);
          }
          return;
        }
        const joining = !seenPeers.has(msg.clientId);
        seenPeers.set(msg.clientId, msg.connectionId);
        if (joining) {
          for (const joinHandler of peerJoinHandlers) {
            joinHandler(msg.clientId);
          }
        }
        for (const msgHandler of messageHandlers) {
          msgHandler(msg, msg.clientId);
        }
      })
      .catch(() => {
        // Ignore undecryptable or foreign messages on shared public brokers.
      });
  });

  activeClient.on('error', (err) => {
    if (disconnected) {
      return;
    }
    const normalized = err instanceof Error ? err : new Error(String(err));
    for (const handler of errorHandlers) {
      handler(normalized);
    }
  });

  activeClient.on('close', () => {
    if (disconnected) {
      return;
    }
    for (const peerId of seenPeers.keys()) {
      for (const leaveHandler of peerLeaveHandlers) {
        leaveHandler(peerId);
      }
    }
    seenPeers.clear();
  });

  return {
    kind: 'mqtt',
    async send(message: WireMessage): Promise<void> {
      if (disconnected) {
        return;
      }
      const envelope = await encryptRoomMessage(
        options.roomId,
        options.roomSecret,
        { ...message, connectionId },
      );
      const serialized = JSON.stringify(envelope);
      await new Promise<void>((resolve, reject) => {
        activeClient.publish(topic, serialized, { qos: 1 }, (err) => {
          if (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          } else {
            resolve();
          }
        });
      });
    },
    onMessage(handler): void {
      messageHandlers.add(handler);
    },
    onPeerJoin(handler): void {
      peerJoinHandlers.add(handler);
    },
    onPeerLeave(handler): void {
      peerLeaveHandlers.add(handler);
    },
    onError(handler): void {
      errorHandlers.add(handler);
    },
    async disconnect(): Promise<void> {
      if (disconnected) {
        return;
      }
      disconnected = true;
      messageHandlers.clear();
      peerJoinHandlers.clear();
      peerLeaveHandlers.clear();
      errorHandlers.clear();
      seenPeers.clear();
      seenEnvelopes.clear();
      if (leavePayload && activeClient.connected) {
        activeClient.publish(topic, leavePayload, { qos: 0 });
      }
      await new Promise<void>((resolve) => {
        activeClient.end(true, () => resolve());
      });
    },
  };
}
