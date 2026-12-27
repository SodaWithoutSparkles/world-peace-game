import { connect, type MqttClient } from 'mqtt';
import {
  decryptRoomMessage,
  encryptRoomMessage,
  mqttTopicForRoom,
} from './roomCrypto.ts';
import {
  DEFAULT_MQTT_BROKERS,
  DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
  selectPinnedBrokerIndex,
  type MqttTransportOptions,
  type TransportAdapter,
  type WireMessage,
} from './types.ts';

const MQTT_RECONNECT_PERIOD_MS = 4_000;
const MQTT_MAX_RECONNECT_ATTEMPTS = 5;
const PRESENCE_RETRY_INTERVAL_MS = 5_000;
const PRESENCE_MAX_RETRIES = 5;

export function resolveMqttBrokers(
  roomId: string,
  brokers?: readonly string[],
  connectAll = false,
  brokerIndex?: number,
): string[] {
  const pool = brokers && brokers.length > 0 ? brokers : DEFAULT_MQTT_BROKERS;
  const unique = [...new Set(pool.map((url) => url.trim()).filter((url) => url.length > 0))];
  if (unique.length === 0) return [DEFAULT_MQTT_BROKERS[0]];
  if (connectAll) return unique;
  const idx = brokerIndex !== undefined && Number.isInteger(brokerIndex) && brokerIndex >= 0
    ? brokerIndex % unique.length
    : selectPinnedBrokerIndex(roomId, unique.length);
  return [unique[idx]];
}

function connectToBroker(
  brokerUrl: string,
  topic: string,
  connectTimeoutMs: number,
  leavePayload?: string,
): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // Use a random broker clientId (clean: true keeps no session state) so a
    // duplicated tab or slow half-open mobile socket cannot kick the live one.
    const client = connect(brokerUrl, {
      clean: true,
      connectTimeout: connectTimeoutMs,
      reconnectPeriod: MQTT_RECONNECT_PERIOD_MS,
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
  const targetBrokers = resolveMqttBrokers(
    options.roomId,
    options.brokers,
    options.connectAll,
    options.brokerIndex,
  );
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS;
  const topic = await mqttTopicForRoom(options.roomId);
  // Scope the broker's departure notice to this connection. A late will from
  // a refreshed tab must not remove the replacement connection.
  const connectionId = globalThis.crypto.randomUUID();
  const leavePayload = options.clientId && JSON.stringify(await encryptRoomMessage(
    options.roomId, options.roomSecret, { type: 'leave', clientId: options.clientId, connectionId },
  ));

  const results = await Promise.allSettled(
    targetBrokers.map((brokerUrl) => connectToBroker(brokerUrl, topic, connectTimeoutMs, leavePayload)),
  );
  const activeClients: MqttClient[] = [];
  const errors: string[] = [];

  for (let i = 0; i < results.length; i += 1) {
    const result = results[i];
    if (result.status === 'fulfilled') {
      activeClients.push(result.value);
    } else {
      const reason = result.reason;
      errors.push(`${targetBrokers[i]}: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }

  if (activeClients.length === 0) {
    throw new Error(`All MQTT brokers failed: ${errors.join('; ')}`);
  }

  const messageHandlers = new Set<(message: WireMessage, peerId: string) => void>();
  const peerJoinHandlers = new Set<(peerId: string) => void>();
  const peerLeaveHandlers = new Set<(peerId: string) => void>();
  const errorHandlers = new Set<(error: Error) => void>();
  const textEncoder = new TextEncoder();
  const seenPeers = new Map<string, string | undefined>();
  const seenEnvelopes = new Set<string>();
  const deadClients = new Set<MqttClient>();
  const MAX_ENVELOPE_BYTES = 65_536;
  const MAX_SEEN_ENVELOPES = 500;
  let disconnected = false;
  let presenceTimer: ReturnType<typeof setInterval> | null = null;
  let presenceRetries = 0;

  const emitError = (err: unknown): void => {
    const normalized = err instanceof Error ? err : new Error(String(err));
    for (const handler of errorHandlers) {
      handler(normalized);
    }
  };

  const stopPresenceLoop = (): void => {
    if (presenceTimer !== null) {
      clearInterval(presenceTimer);
      presenceTimer = null;
    }
  };

  const publishPresence = (reply: boolean): void => {
    if (!options.clientId || disconnected) return;
    void encryptRoomMessage(options.roomId, options.roomSecret, {
      type: 'join',
      clientId: options.clientId,
      connectionId,
      reply,
    }).then((envelope) => {
      if (disconnected) return;
      const serialized = JSON.stringify(envelope);
      for (const client of activeClients) {
        if (client.connected) {
          client.publish(topic, serialized, { qos: 1 });
        }
      }
    }).catch(() => {
      // Best-effort presence ping; WebRTC or subsequent messages also discover peers.
    });
  };

  const startPresenceLoop = (): void => {
    if (!options.clientId || disconnected || seenPeers.size > 0) return;
    stopPresenceLoop();
    presenceRetries = 0;
    publishPresence(false);
    presenceTimer = setInterval(() => {
      if (disconnected || seenPeers.size > 0 || presenceRetries >= PRESENCE_MAX_RETRIES) {
        stopPresenceLoop();
        return;
      }
      presenceRetries += 1;
      publishPresence(false);
    }, PRESENCE_RETRY_INTERVAL_MS);
  };

  const clearPeersIfNoneConnected = (): void => {
    if (activeClients.some((c) => c.connected)) {
      return;
    }
    for (const peerId of seenPeers.keys()) {
      for (const leaveHandler of peerLeaveHandlers) {
        leaveHandler(peerId);
      }
    }
    seenPeers.clear();
  };

  const handleIncomingPayload = (incomingTopic: string, payload: string | Buffer): void => {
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
    type Payload =
      | (WireMessage & { connectionId?: string })
      | { type: 'leave'; clientId: string; connectionId?: string }
      | { type: 'join'; clientId: string; connectionId?: string; reply?: boolean };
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
        stopPresenceLoop();
        const joining = !seenPeers.has(msg.clientId);
        const isNewConnection = seenPeers.get(msg.clientId) !== msg.connectionId;
        seenPeers.set(msg.clientId, msg.connectionId);
        if (joining) {
          for (const joinHandler of peerJoinHandlers) {
            joinHandler(msg.clientId);
          }
        }
        if (msg.type === 'join') {
          if (isNewConnection && !msg.reply) {
            publishPresence(true);
          }
          return;
        }
        for (const msgHandler of messageHandlers) {
          msgHandler(msg, msg.clientId);
        }
      })
      .catch(() => {
        // Ignore undecryptable or foreign messages on shared public brokers.
      });
  };

  for (const client of activeClients) {
    let reconnectAttempts = 0;

    client.on('message', handleIncomingPayload);

    client.on('connect', () => {
      if (disconnected) return;
      reconnectAttempts = 0;
      client.subscribe(topic, { qos: 1 }, (subErr) => {
        if (disconnected) return;
        if (subErr) {
          emitError(subErr);
          return;
        }
        startPresenceLoop();
      });
    });

    client.on('reconnect', () => {
      if (disconnected) return;
      reconnectAttempts += 1;
      if (reconnectAttempts > MQTT_MAX_RECONNECT_ATTEMPTS) {
        deadClients.add(client);
        client.end(true);
        if (deadClients.size >= activeClients.length) {
          stopPresenceLoop();
          clearPeersIfNoneConnected();
          emitError(new Error('MQTT disconnected after reconnect limit'));
        }
      }
    });

    client.on('error', (err) => {
      if (disconnected) return;
      emitError(err);
    });

    client.on('close', () => {
      if (disconnected) return;
      clearPeersIfNoneConnected();
    });
  }

  startPresenceLoop();

  return {
    kind: 'mqtt',
    async send(message: WireMessage): Promise<void> {
      if (disconnected) {
        return;
      }
      const connectedClients = activeClients.filter((c) => c.connected);
      if (connectedClients.length === 0) {
        throw new Error('MQTT transport is not connected');
      }
      const envelope = await encryptRoomMessage(
        options.roomId,
        options.roomSecret,
        { ...message, connectionId },
      );
      const serialized = JSON.stringify(envelope);
      const sendResults = await Promise.allSettled(
        connectedClients.map((client) => new Promise<void>((resolve, reject) => {
          client.publish(topic, serialized, { qos: 1 }, (err) => {
            if (err) {
              reject(err instanceof Error ? err : new Error(String(err)));
            } else {
              resolve();
            }
          });
        })),
      );
      if (!sendResults.some((r) => r.status === 'fulfilled')) {
        const firstErr = sendResults.find((r) => r.status === 'rejected');
        throw firstErr && firstErr.status === 'rejected'
          ? firstErr.reason
          : new Error('MQTT publish failed');
      }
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
      // Surface partial broker failures once a listener attaches.
      for (const msg of errors) {
        handler(new Error(msg));
      }
    },
    async disconnect(): Promise<void> {
      if (disconnected) {
        return;
      }
      disconnected = true;
      stopPresenceLoop();
      messageHandlers.clear();
      peerJoinHandlers.clear();
      peerLeaveHandlers.clear();
      errorHandlers.clear();
      seenPeers.clear();
      seenEnvelopes.clear();
      await Promise.all(activeClients.map((client) => {
        if (leavePayload && client.connected) {
          client.publish(topic, leavePayload, { qos: 0 });
        }
        return new Promise<void>((resolve) => {
          client.end(true, () => resolve());
        });
      }));
    },
  };
}
