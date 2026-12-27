import type { MqttClient } from 'mqtt';
import type { Locale } from '../i18n/types.ts';
import { connectFirstAvailableLobbyBroker } from './lobbyMqtt.ts';
import {
  createLobbyHostIdentity,
  LOBBY_HEARTBEAT_INTERVAL_MS,
  LOBBY_HEARTBEAT_TTL_MS,
  LOBBY_MAX_AGE_MS,
  lobbyTopicForRoom,
  signLobbyClosedMessage,
  signLobbyOpenMessage,
  type LobbyHostIdentity,
} from './publicLobby.ts';
import { DEFAULT_MQTT_BROKERS, DEFAULT_MQTT_CONNECT_TIMEOUT_MS } from './types.ts';

const MESSAGE_EXPIRY_SEC = Math.ceil(LOBBY_HEARTBEAT_TTL_MS / 1000);

// A room keeps its signing identity and sequence across broker connections.
export interface LobbyListingState {
  identity?: LobbyHostIdentity;
  seq: number;
  createdAt: number;
  closing?: Promise<void>;
}

export interface PublicLobbyPublisherOptions {
  roomId: string;
  roomSecret: string;
  code: string;
  locale: Locale;
  brokers?: readonly string[];
  connectTimeoutMs?: number;
  listing?: LobbyListingState;
  connect?: typeof connectFirstAvailableLobbyBroker;
}

export class PublicLobbyPublisher {
  private readonly roomId: string;
  private readonly roomSecret: string;
  private readonly code: string;
  private locale: Locale;
  private readonly topic: string;
  private readonly brokers: readonly string[];
  private readonly connectTimeoutMs: number;
  private readonly listing: LobbyListingState;
  private readonly connect: typeof connectFirstAvailableLobbyBroker;
  private client: MqttClient | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private createdAt = 0;
  private active = false;
  private stopped = false;

  constructor(options: PublicLobbyPublisherOptions) {
    this.roomId = options.roomId;
    this.roomSecret = options.roomSecret;
    this.code = options.code;
    this.locale = options.locale;
    this.topic = lobbyTopicForRoom(options.roomId);
    this.brokers = options.brokers && options.brokers.length > 0 ? options.brokers : DEFAULT_MQTT_BROKERS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS;
    this.listing = options.listing ?? { seq: 0, createdAt: 0 };
    this.connect = options.connect ?? connectFirstAvailableLobbyBroker;
  }

  setLocale(locale: Locale): void {
    this.locale = locale;
  }

  isActive(): boolean {
    return this.active && !this.stopped;
  }

  async publish(): Promise<void> {
    // Wait for the previous retained-message clear before opening on the same topic.
    await this.listing.closing;
    if (this.stopped) return;
    if (!this.listing.identity) {
      const identity = await createLobbyHostIdentity();
      if (this.stopped) return;
      this.listing.identity = identity;
    }

    const client = await this.connect(this.brokers, this.connectTimeoutMs, {
      willTopic: this.topic,
    });
    if (this.stopped) {
      client.end(false);
      return;
    }
    this.client = client;
    this.createdAt = Math.max(Date.now(), this.listing.createdAt + 1);
    this.listing.createdAt = this.createdAt;
    this.active = true;

    client.on('close', () => {
      if (this.client === client) {
        this.active = false;
        this.stopHeartbeat();
      }
    });

    await this.sendHeartbeat();
    if (this.stopped) return;
    if (!this.active || !client.connected) {
      throw new Error('Lobby MQTT closed before publish completed');
    }

    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || !this.active) {
        this.stopHeartbeat();
        return;
      }
      if (Date.now() - this.createdAt >= LOBBY_MAX_AGE_MS) {
        void this.unpublish();
        return;
      }
      void this.sendHeartbeat().catch(() => {});
    }, LOBBY_HEARTBEAT_INTERVAL_MS);
  }

  async unpublish(): Promise<void> {
    if (this.stopped) return this.listing.closing;
    this.stopped = true;
    this.active = false;
    this.stopHeartbeat();

    const client = this.client;
    this.client = null;
    if (!client) return;
    this.listing.closing = this.closeListing(client);
    await this.listing.closing;
  }

  private async closeListing(client: MqttClient): Promise<void> {
    const identity = this.listing.identity;
    // QoS 1 callbacks can remain pending after a socket closes. Bound the
    // entire shutdown so the next publisher can still acquire the listing.
    let stopped = false;
    let ending = false;
    let interrupt!: () => void;
    const interrupted = new Promise<void>((resolve) => { interrupt = resolve; });
    client.once('close', interrupt);
    const timer = setTimeout(interrupt, Math.min(this.connectTimeoutMs, DEFAULT_MQTT_CONNECT_TIMEOUT_MS));
    const shutdown = async () => {
      if (!client.connected || !identity) return;
      const now = Math.max(Date.now(), this.createdAt);
      const closed = await signLobbyClosedMessage(identity, {
        roomId: this.roomId,
        seq: ++this.listing.seq,
        createdAt: this.createdAt || now,
        updatedAt: now,
        expiresAt: now + LOBBY_HEARTBEAT_TTL_MS,
      });
      if (stopped || !client.connected) return;
      await Promise.all([
        this.publishRaw(client, JSON.stringify(closed), false),
        this.publishRaw(client, '', true),
      ]);
      if (stopped || !client.connected) return;
      // A graceful disconnect suppresses the unsequenced Last Will clear.
      ending = true;
      await new Promise<void>((resolve) => client.end(false, () => resolve()));
    };
    try {
      await Promise.race([shutdown(), interrupted]);
    } catch {
      // Best-effort clear; Last Will and TTL handle failures.
    } finally {
      stopped = true;
      clearTimeout(timer);
      client.removeListener('close', interrupt);
      if (!ending) client.end(true);
    }
  }

  private async sendHeartbeat(): Promise<void> {
    const client = this.client;
    const identity = this.listing.identity;
    if (!client || !client.connected || !identity || this.stopped) return;

    const now = Math.max(Date.now(), this.createdAt);
    const createdAt = this.createdAt || now;
    const expiresAt = Math.min(createdAt + LOBBY_MAX_AGE_MS, now + LOBBY_HEARTBEAT_TTL_MS);
    if (expiresAt <= now) {
      void this.unpublish();
      return;
    }
    const msg = await signLobbyOpenMessage(identity, {
      roomId: this.roomId,
      roomSecret: this.roomSecret,
      code: this.code,
      locale: this.locale,
      seq: ++this.listing.seq,
      createdAt,
      updatedAt: now,
      expiresAt,
    });
    if (this.stopped || !client.connected) return;
    await this.publishRaw(client, JSON.stringify(msg), true, MESSAGE_EXPIRY_SEC);
  }

  private publishRaw(
    client: MqttClient,
    payload: string,
    retain: boolean,
    messageExpiryInterval?: number,
  ): Promise<void> {
    const timeoutMs = Math.min(this.connectTimeoutMs, DEFAULT_MQTT_CONNECT_TIMEOUT_MS);
    return new Promise((resolve, reject) => {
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
        finish(new Error('Lobby MQTT closed before publish ack'));
      };
      const timer = setTimeout(() => {
        finish(new Error(`Lobby MQTT publish timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      client.once('close', onClose);
      client.publish(
        this.topic,
        payload,
        {
          qos: 1,
          retain,
          properties: messageExpiryInterval ? { messageExpiryInterval } : undefined,
        },
        (err) => {
          finish(err);
        },
      );
    });
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
