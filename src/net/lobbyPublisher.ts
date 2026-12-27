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

export interface PublicLobbyPublisherOptions {
  roomId: string;
  roomSecret: string;
  code: string;
  locale: Locale;
  brokers?: readonly string[];
  connectTimeoutMs?: number;
}

export class PublicLobbyPublisher {
  private readonly roomId: string;
  private readonly roomSecret: string;
  private readonly code: string;
  private locale: Locale;
  private readonly topic: string;
  private readonly brokers: readonly string[];
  private readonly connectTimeoutMs: number;
  private identity: LobbyHostIdentity | null = null;
  private client: MqttClient | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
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
  }

  setLocale(locale: Locale): void {
    this.locale = locale;
  }

  isActive(): boolean {
    return this.active && !this.stopped;
  }

  async publish(): Promise<void> {
    if (this.stopped) return;
    if (!this.identity) {
      this.identity = await createLobbyHostIdentity();
    }
    if (this.stopped) return;

    const client = await connectFirstAvailableLobbyBroker(this.brokers, this.connectTimeoutMs, {
      willTopic: this.topic,
    });
    if (this.stopped) {
      client.end(true);
      return;
    }
    this.client = client;
    this.createdAt = Date.now();
    this.active = true;

    client.on('close', () => {
      if (this.client === client) {
        this.active = false;
        this.stopHeartbeat();
      }
    });

    await this.sendHeartbeat();
    if (this.stopped || !this.active) return;

    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || !this.active) {
        this.stopHeartbeat();
        return;
      }
      if (Date.now() - this.createdAt >= LOBBY_MAX_AGE_MS) {
        void this.unpublish();
        return;
      }
      void this.sendHeartbeat();
    }, LOBBY_HEARTBEAT_INTERVAL_MS);
  }

  async unpublish(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.active = false;
    this.stopHeartbeat();

    const client = this.client;
    const identity = this.identity;
    this.client = null;
    if (!client) return;

    try {
      if (client.connected && identity) {
        const now = Date.now();
        this.seq += 1;
        const closed = await signLobbyClosedMessage(identity, {
          roomId: this.roomId,
          seq: this.seq,
          createdAt: this.createdAt || now,
          updatedAt: now,
          expiresAt: now + LOBBY_HEARTBEAT_TTL_MS,
        });
        await Promise.allSettled([
          this.publishRaw(client, JSON.stringify(closed), false),
          this.publishRaw(client, '', true),
        ]);
      }
    } catch {
      // Best-effort clear; Last Will and TTL handle failures.
    } finally {
      await new Promise<void>((resolve) => {
        client.end(true, () => resolve());
      });
    }
  }

  private async sendHeartbeat(): Promise<void> {
    const client = this.client;
    const identity = this.identity;
    if (!client || !client.connected || !identity || this.stopped) return;

    const now = Date.now();
    const createdAt = this.createdAt || now;
    const expiresAt = Math.min(createdAt + LOBBY_MAX_AGE_MS, now + LOBBY_HEARTBEAT_TTL_MS);
    if (expiresAt <= now) {
      void this.unpublish();
      return;
    }
    this.seq += 1;
    const msg = await signLobbyOpenMessage(identity, {
      roomId: this.roomId,
      roomSecret: this.roomSecret,
      code: this.code,
      locale: this.locale,
      seq: this.seq,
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
    return new Promise((resolve, reject) => {
      client.publish(
        this.topic,
        payload,
        {
          qos: 1,
          retain,
          properties: messageExpiryInterval ? { messageExpiryInterval } : undefined,
        },
        (err) => {
          if (err) reject(err);
          else resolve();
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
