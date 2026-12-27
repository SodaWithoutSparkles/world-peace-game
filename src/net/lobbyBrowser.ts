import type { MqttClient } from 'mqtt';
import { connectFirstAvailableLobbyBroker } from './lobbyMqtt.ts';
import {
  LOBBY_WILDCARD_TOPIC,
  LobbyDirectory,
  verifyLobbyMessage,
  type LobbyEntry,
} from './publicLobby.ts';
import { DEFAULT_MQTT_BROKERS, DEFAULT_MQTT_CONNECT_TIMEOUT_MS } from './types.ts';

const PRUNE_INTERVAL_MS = 5_000;

export type LobbyBrowserStatus = 'idle' | 'connecting' | 'ready' | 'error';

export interface PublicLobbyBrowserOptions {
  brokers?: readonly string[];
  connectTimeoutMs?: number;
  onUpdate: (entries: LobbyEntry[]) => void;
  onStatus: (status: LobbyBrowserStatus) => void;
}

export class PublicLobbyBrowser {
  private readonly directory = new LobbyDirectory();
  private readonly brokers: readonly string[];
  private readonly connectTimeoutMs: number;
  private readonly onUpdate: (entries: LobbyEntry[]) => void;
  private readonly onStatus: (status: LobbyBrowserStatus) => void;
  private client: MqttClient | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private epoch = 0;
  private disposed = false;

  constructor(options: PublicLobbyBrowserOptions) {
    this.brokers = options.brokers && options.brokers.length > 0 ? options.brokers : DEFAULT_MQTT_BROKERS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS;
    this.onUpdate = options.onUpdate;
    this.onStatus = options.onStatus;
  }

  getEntries(): LobbyEntry[] {
    return this.directory.list();
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    const epoch = ++this.epoch;
    this.closeSocket();
    this.directory.clear();
    this.onStatus('connecting');
    this.onUpdate([]);

    try {
      const client = await connectFirstAvailableLobbyBroker(this.brokers, this.connectTimeoutMs, {
        subscribeTopic: LOBBY_WILDCARD_TOPIC,
      });
      if (this.disposed || epoch !== this.epoch) {
        client.end(true);
        return;
      }
      this.client = client;

      client.on('message', (topic, payload) => {
        if (this.disposed || epoch !== this.epoch) return;
        const raw = typeof payload === 'string' ? payload : new Uint8Array(payload);
        void verifyLobbyMessage(topic, raw).then((verified) => {
          if (this.disposed || epoch !== this.epoch) return;
          if (this.directory.apply(verified).changed) {
            this.onUpdate(this.directory.list());
          }
        }).catch(() => {
          // Drop malformed or unverified lobby payloads silently.
        });
      });

      client.on('error', () => {
        if (this.disposed || epoch !== this.epoch) return;
        this.onStatus('error');
      });

      this.pruneTimer = setInterval(() => {
        if (this.disposed || epoch !== this.epoch) return;
        if (this.directory.prune()) {
          this.onUpdate(this.directory.list());
        }
      }, PRUNE_INTERVAL_MS);

      this.onStatus('ready');
    } catch {
      if (this.disposed || epoch !== this.epoch) return;
      this.onStatus('error');
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch += 1;
    this.closeSocket();
    this.directory.clear();
  }

  private closeSocket(): void {
    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.client) {
      const prev = this.client;
      this.client = null;
      try {
        prev.end(true);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
