import { connect, type MqttClient } from 'mqtt';
import { DEFAULT_MQTT_BROKERS } from './types.ts';

export function connectLobbyBroker(
  brokerUrl: string,
  connectTimeoutMs: number,
  options?: { subscribeTopic?: string; willTopic?: string },
): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const client = connect(brokerUrl, {
      clean: true,
      protocolVersion: 5,
      connectTimeout: connectTimeoutMs,
      reconnectPeriod: 0,
      will: options?.willTopic
        ? { topic: options.willTopic, payload: '', qos: 1, retain: true }
        : undefined,
    });

    const cleanup = (): void => {
      client.removeListener('connect', onConnect);
      client.removeListener('error', onError);
      client.removeListener('close', onClose);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      try {
        client.end(true);
      } catch {
        // Ignore cleanup errors.
      }
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error(`Lobby MQTT timeout (${brokerUrl})`));
    }, connectTimeoutMs);

    const onError = (err: Error): void => {
      fail(err instanceof Error ? err : new Error(String(err)));
    };

    const onClose = (): void => {
      fail(new Error(`Lobby MQTT closed (${brokerUrl})`));
    };

    const onConnect = (): void => {
      if (!options?.subscribeTopic) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(client);
        return;
      }
      client.subscribe(options.subscribeTopic, { qos: 1 }, (subErr) => {
        if (subErr) {
          fail(subErr instanceof Error ? subErr : new Error(String(subErr)));
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(client);
      });
    };

    client.on('connect', onConnect);
    client.on('error', onError);
    client.on('close', onClose);
  });
}

export async function connectFirstAvailableLobbyBroker(
  brokers: readonly string[],
  connectTimeoutMs: number,
  options?: { subscribeTopic?: string; willTopic?: string },
): Promise<MqttClient> {
  const list = brokers.length > 0 ? brokers : DEFAULT_MQTT_BROKERS;
  const errors: string[] = [];
  for (const brokerUrl of list) {
    try {
      return await connectLobbyBroker(brokerUrl, connectTimeoutMs, options);
    } catch (err) {
      errors.push(`${brokerUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`All lobby MQTT brokers failed: ${errors.join('; ')}`);
}
