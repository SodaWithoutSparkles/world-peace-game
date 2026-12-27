import type { GameOp, GameState, PlayerId } from '../game/types.ts';

export const DEFAULT_WEBRTC_TIMEOUT_MS = 10_000;
export const DEFAULT_MQTT_CONNECT_TIMEOUT_MS = 5_000;

export const DEFAULT_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
] as const;

// Deterministically spread rooms across brokers so host and joiner agree on
// the same single broker without routing every room to index 0.
export function selectPinnedBrokerIndex(roomId: string, count: number): number {
  if (count <= 1) return 0;
  let hash = 0;
  for (let i = 0; i < roomId.length; i += 1) {
    hash = ((hash << 5) - hash + roomId.charCodeAt(i)) | 0;
  }
  return (hash >>> 0) % count;
}

export type TransportKind = 'webrtc' | 'mqtt';

export type TransportStatus =
  | 'connecting_webrtc'
  | 'connected_webrtc'
  | 'falling_back_mqtt'
  | 'connected_mqtt'
  | 'disconnected'
  | 'error';

// The first game has no matchId, so older invites still work. Rematches use
// the accepted invitation ID to isolate traffic from previous games.
export type WireMessage = { matchId?: string } & (
  | {
      type: 'rematch';
      clientId: string;
      sender: PlayerId;
      stateHash: string;
      requestId: string;
      decision: 'request' | 'accept' | 'decline';
    }
  | {
      type: 'hello';
      clientId: string;
      sender: PlayerId;
      publicRoom?: true;
      selectedGuestId?: string;
      requestReply?: true;
      round: number;
      stateHash: string;
    }
  | {
      type: 'delta';
      clientId: string;
      sender: PlayerId;
      seq: number;
      op: GameOp;
      prevHash: string;
      stateHash: string;
    }
  | {
      type: 'heartbeat_hash';
      clientId: string;
      sender: PlayerId;
      round: number;
      seq: number;
      stateHash: string;
    }
  | {
      type: 'sync_request';
      clientId: string;
      sender: PlayerId;
      localHash: string;
      round: number;
      seq: number;
    }
  | {
      type: 'sync_state';
      clientId: string;
      sender: PlayerId;
      state: GameState;
      stateHash: string;
    }
);

export interface EncryptedEnvelope {
  v: 1;
  iv: string;
  ct: string;
}

export interface TransportAdapter {
  readonly kind: TransportKind;
  send(message: WireMessage): Promise<void>;
  onMessage(handler: (message: WireMessage, peerId: string) => void): void;
  onPeerJoin(handler: (peerId: string) => void): void;
  onPeerLeave(handler: (peerId: string) => void): void;
  onError(handler: (error: Error) => void): void;
  disconnect(): Promise<void>;
}

export interface WebRtcTransportOptions {
  roomId: string;
  roomSecret: string;
  appId?: string;
}

export interface MqttTransportOptions {
  roomId: string;
  roomSecret: string;
  brokers?: readonly string[];
  connectAll?: boolean;
  brokerIndex?: number;
  connectTimeoutMs?: number;
  clientId?: string;
}

export type CreateWebRtcTransport = (
  options: WebRtcTransportOptions,
) => Promise<TransportAdapter> | TransportAdapter;

export type CreateMqttTransport = (
  options: MqttTransportOptions,
) => Promise<TransportAdapter> | TransportAdapter;

export interface TransportFactories {
  createWebRtcTransport?: CreateWebRtcTransport;
  createMqttTransport?: CreateMqttTransport;
}

export interface NetworkConfig {
  roomId: string;
  roomSecret: string;
  webrtcTimeoutMs?: number;
  mqttConnectTimeoutMs?: number;
  mqttBrokers?: readonly string[];
  mqttConnectAll?: boolean;
  mqttBrokerIndex?: number;
  webrtcAppId?: string;
  clientId?: string;
  factories?: TransportFactories;
}

export interface InviteParams {
  roomId: string;
  roomSecret: string;
}
