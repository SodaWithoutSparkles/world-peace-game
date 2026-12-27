import { connect, type MqttClient } from 'mqtt';
import {
  decryptRoomMessage,
  encryptRoomMessage,
  isEncryptedEnvelope,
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
  connectBroker = connectToBroker,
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
    targetBrokers.map((brokerUrl) => connectBroker(brokerUrl, topic, connectTimeoutMs, leavePayload)),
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
  // Each broker can independently lose its connection to either player.
  const seenPeers = new Map<string, Map<MqttClient, string | undefined>>();
  const seenEnvelopes = new Map<string, Set<MqttClient>>();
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

  const publishPresence = (reply: boolean, target?: MqttClient): void => {
    if (!options.clientId || disconnected) return;
    void encryptRoomMessage(options.roomId, options.roomSecret, {
      type: 'join',
      clientId: options.clientId,
      connectionId,
      reply,
    }).then((envelope) => {
      if (disconnected) return;
      const serialized = JSON.stringify(envelope);
      for (const client of target ? [target] : activeClients) {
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

  const removePeerRoute = (peerId: string, client: MqttClient): void => {
    const routes = seenPeers.get(peerId);
    if (!routes?.delete(client) || routes.size > 0) return;
    seenPeers.delete(peerId);
    for (const handler of peerLeaveHandlers) handler(peerId);
  };

  const handleIncomingPayload = async (
    client: MqttClient,
    incomingTopic: string,
    payload: string | Buffer,
  ): Promise<void> => {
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
    if (!isEncryptedEnvelope(parsed)) return;
    const key = `${parsed.iv}:${parsed.ct}`;
    if (seenEnvelopes.get(key)?.has(client)) return;
    type Payload =
      | (WireMessage & { connectionId?: string })
      | { type: 'leave'; clientId: string; connectionId?: string }
      | { type: 'join'; clientId: string; connectionId?: string; reply?: boolean };
    const msg = await decryptRoomMessage<Payload>(options.roomId, options.roomSecret, parsed);
    if (disconnected || typeof msg !== 'object' || msg === null ||
        typeof msg.clientId !== 'string' || msg.clientId === options.clientId) return;

    // MQTT reuses the same encrypted will after an automatic reconnect.
    // Process presence per route before deduplicating game messages.
    let routes = seenPeers.get(msg.clientId);
    if (msg.type === 'leave') {
      if (routes?.get(client) === msg.connectionId) removePeerRoute(msg.clientId, client);
      return;
    }
    const previous = seenEnvelopes.get(key);
    if (previous) {
      previous.add(client);
      if (routes?.has(client) && routes.get(client) !== msg.connectionId) return;
    } else if (msg.type !== 'join') {
      seenEnvelopes.set(key, new Set([client]));
      if (seenEnvelopes.size > MAX_SEEN_ENVELOPES) {
        const oldest = seenEnvelopes.keys().next().value;
        if (oldest !== undefined) seenEnvelopes.delete(oldest);
      }
    }
    stopPresenceLoop();
    if (!routes) {
      routes = new Map();
      seenPeers.set(msg.clientId, routes);
    }
    const joining = routes.size === 0;
    routes.set(client, msg.connectionId);
    if (joining) {
      for (const handler of peerJoinHandlers) handler(msg.clientId);
    }
    if (msg.type === 'join') {
      if (!msg.reply) publishPresence(true, client);
      return;
    }

    if (previous) return;
    for (const handler of messageHandlers) handler(msg, msg.clientId);
  };

  for (const client of activeClients) {
    let reconnectAttempts = 0;

    // MQTT may acknowledge delivery while decryption is still pending.
    // Process close in order, after received packets and before reconnect traffic.
    let pending = Promise.resolve();
    client.on('message', (incomingTopic, payload) => {
      pending = pending
        .then(() => handleIncomingPayload(client, incomingTopic, payload))
        .catch(() => {
          // Ignore undecryptable or foreign messages on shared public brokers.
        });
      return pending;
    });

    client.on('connect', () => {
      if (disconnected) return;
      reconnectAttempts = 0;
      client.subscribe(topic, { qos: 1 }, (subErr) => {
        if (disconnected) return;
        if (subErr) {
          emitError(subErr);
          return;
        }
        if (seenPeers.size > 0) publishPresence(false, client);
        else startPresenceLoop();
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
      pending = pending.then(() => {
        for (const peerId of seenPeers.keys()) removePeerRoute(peerId, client);
      });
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
      const publishAttempts = connectedClients.map((client) => new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (err?: unknown): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          client.removeListener('close', onClose);
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else resolve();
        };
        const onClose = (): void => {
          finish(new Error('MQTT connection closed before publish ack'));
        };
        const timer = setTimeout(() => {
          finish(new Error(`MQTT publish timeout after ${connectTimeoutMs}ms`));
        }, connectTimeoutMs);
        client.once('close', onClose);
        client.publish(topic, serialized, { qos: 1 }, (err) => {
          finish(err);
        });
      }));
      try {
        await Promise.any(publishAttempts);
      } catch (err) {
        if (err instanceof AggregateError && err.errors.length > 0) {
          throw err.errors[0];
        }
        throw new Error('MQTT publish failed');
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
