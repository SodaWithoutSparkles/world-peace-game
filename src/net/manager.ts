import {
  DEFAULT_MQTT_BROKERS,
  DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_TIMEOUT_MS,
  type CreateMqttTransport,
  type CreateWebRtcTransport,
  type NetworkConfig,
  type TransportAdapter,
  type TransportKind,
  type TransportStatus,
  type WireMessage,
} from './types.ts';

export class NetworkManager {
  private readonly config: NetworkConfig;
  private status: TransportStatus = 'disconnected';
  private activeTransport: TransportAdapter | null = null;
  private activeTransportToken = 0;
  private webrtcFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionEpoch = 0;

  private readonly messageHandlers = new Set<(message: WireMessage, peerId: string) => void>();
  private readonly statusHandlers = new Set<(status: TransportStatus) => void>();
  private readonly peerJoinHandlers = new Set<(peerId: string) => void>();
  private readonly peerLeaveHandlers = new Set<(peerId: string) => void>();
  private readonly errorHandlers = new Set<(error: Error) => void>();

  constructor(config: NetworkConfig) {
    this.config = config;
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  getActiveTransportKind(): TransportKind | null {
    return this.activeTransport ? this.activeTransport.kind : null;
  }

  onMessage(handler: (message: WireMessage, peerId: string) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: (status: TransportStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onPeerJoin(handler: (peerId: string) => void): () => void {
    this.peerJoinHandlers.add(handler);
    return () => this.peerJoinHandlers.delete(handler);
  }

  onPeerLeave(handler: (peerId: string) => void): () => void {
    this.peerLeaveHandlers.add(handler);
    return () => this.peerLeaveHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  async connect(): Promise<void> {
    this.connectionEpoch += 1;
    const epoch = this.connectionEpoch;
    this.clearFallbackTimer();
    await this.teardownActiveTransport();
    if (epoch !== this.connectionEpoch) {
      return;
    }

    this.setStatus('connecting_webrtc');
    const webrtcTimeoutMs = this.config.webrtcTimeoutMs ?? DEFAULT_WEBRTC_TIMEOUT_MS;

    try {
      const factory = await this.resolveWebRtcFactory();
      if (epoch !== this.connectionEpoch) {
        return;
      }

      const transport = await factory({
        roomId: this.config.roomId,
        roomSecret: this.config.roomSecret,
        appId: this.config.webrtcAppId,
      });

      if (epoch !== this.connectionEpoch) {
        await transport.disconnect();
        return;
      }

      this.attachTransport(transport, epoch);

      this.webrtcFallbackTimer = setTimeout(() => {
        if (epoch !== this.connectionEpoch || this.status !== 'connecting_webrtc') {
          return;
        }
        void this.activateMqttFallback(epoch);
      }, webrtcTimeoutMs);
    } catch (err) {
      this.emitError(err instanceof Error ? err : new Error(String(err)));
      if (epoch === this.connectionEpoch) {
        await this.activateMqttFallback(epoch);
      }
    }
  }

  async switchToMqtt(): Promise<void> {
    if (this.status === 'connected_mqtt' || this.status === 'falling_back_mqtt') {
      return;
    }
    this.connectionEpoch += 1;
    const epoch = this.connectionEpoch;
    await this.activateMqttFallback(epoch);
  }

  async send(message: WireMessage): Promise<void> {
    if (!this.activeTransport) {
      throw new Error('Cannot send message while transport is disconnected');
    }
    await this.activeTransport.send(message);
  }

  async disconnect(): Promise<void> {
    this.connectionEpoch += 1;
    this.clearFallbackTimer();
    await this.teardownActiveTransport();
    this.setStatus('disconnected');
  }

  private async activateMqttFallback(epoch: number): Promise<void> {
    if (epoch !== this.connectionEpoch) {
      return;
    }
    this.clearFallbackTimer();
    this.setStatus('falling_back_mqtt');
    await this.teardownActiveTransport();
    if (epoch !== this.connectionEpoch) {
      return;
    }

    try {
      const factory = await this.resolveMqttFactory();
      if (epoch !== this.connectionEpoch) {
        return;
      }

      const transport = await factory({
        roomId: this.config.roomId,
        roomSecret: this.config.roomSecret,
        brokers: this.config.mqttBrokers ?? DEFAULT_MQTT_BROKERS,
        connectTimeoutMs:
          this.config.mqttConnectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
        clientId: this.config.clientId,
      });

      if (epoch !== this.connectionEpoch) {
        await transport.disconnect();
        return;
      }

      this.attachTransport(transport, epoch);
      this.setStatus('connected_mqtt');
    } catch (err) {
      if (epoch !== this.connectionEpoch) {
        return;
      }
      this.setStatus('error');
      this.emitError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private attachTransport(transport: TransportAdapter, epoch: number): void {
    this.activeTransport = transport;
    const token = ++this.activeTransportToken;

    transport.onMessage((message, peerId) => {
      if (epoch !== this.connectionEpoch || token !== this.activeTransportToken) {
        return;
      }
      for (const handler of this.messageHandlers) {
        handler(message, peerId);
      }
    });

    transport.onPeerJoin((peerId) => {
      if (epoch !== this.connectionEpoch || token !== this.activeTransportToken) {
        return;
      }
      if (transport.kind === 'webrtc' && this.status === 'connecting_webrtc') {
        this.clearFallbackTimer();
        this.setStatus('connected_webrtc');
      }
      for (const handler of this.peerJoinHandlers) {
        handler(peerId);
      }
    });

    transport.onPeerLeave((peerId) => {
      if (epoch !== this.connectionEpoch || token !== this.activeTransportToken) {
        return;
      }
      for (const handler of this.peerLeaveHandlers) {
        handler(peerId);
      }
    });

    transport.onError((error) => {
      if (epoch !== this.connectionEpoch || token !== this.activeTransportToken) {
        return;
      }
      this.emitError(error);
    });
  }

  private async resolveWebRtcFactory(): Promise<CreateWebRtcTransport> {
    if (this.config.factories?.createWebRtcTransport) {
      return this.config.factories.createWebRtcTransport;
    }
    const mod = await import('./webrtcTransport.ts');
    return mod.createWebRtcTransport;
  }

  private async resolveMqttFactory(): Promise<CreateMqttTransport> {
    if (this.config.factories?.createMqttTransport) {
      return this.config.factories.createMqttTransport;
    }
    const mod = await import('./mqttTransport.ts');
    return mod.createMqttTransport;
  }

  private clearFallbackTimer(): void {
    if (this.webrtcFallbackTimer !== null) {
      clearTimeout(this.webrtcFallbackTimer);
      this.webrtcFallbackTimer = null;
    }
  }

  private async teardownActiveTransport(): Promise<void> {
    this.activeTransportToken += 1;
    const transport = this.activeTransport;
    this.activeTransport = null;
    if (transport) {
      await transport.disconnect();
    }
  }

  private setStatus(nextStatus: TransportStatus): void {
    if (this.status === nextStatus) {
      return;
    }
    this.status = nextStatus;
    for (const handler of this.statusHandlers) {
      handler(nextStatus);
    }
  }

  private emitError(error: Error): void {
    for (const handler of this.errorHandlers) {
      handler(error);
    }
  }
}
