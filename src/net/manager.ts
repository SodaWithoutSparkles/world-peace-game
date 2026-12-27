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

type MessageHandler = (message: WireMessage, peerId: string, isCurrentPeer: () => boolean) => void;

export class NetworkManager {
  private readonly config: NetworkConfig;
  private status: TransportStatus = 'disconnected';
  private activeTransport: TransportAdapter | null = null;
  private activeTransportToken = 0;
  private standbyMqtt: TransportAdapter | null = null;
  private standbyMqttToken = 0;
  private standbyMqttPromise: Promise<TransportAdapter | null> | null = null;
  private standbyMqttError: Error | null = null;
  private pendingMqttPeers = new Set<string>();
  private pendingMqttMessages: Array<{ message: WireMessage; peerId: string }> = [];
  private webrtcFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionEpoch = 0;

  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<(status: TransportStatus) => void>();
  private readonly standbyMqttHandlers = new Set<(ready: boolean) => void>();
  private readonly peerJoinHandlers = new Set<(peerId: string) => void>();
  private readonly peerLeaveHandlers = new Set<(peerId: string) => void>();
  private readonly errorHandlers = new Set<(error: Error) => void>();

  constructor(config: NetworkConfig) {
    this.config = { ...config };
  }

  setMqttOptions(brokers: readonly string[], connectAll: boolean): void {
    this.config.mqttBrokers = brokers;
    this.config.mqttConnectAll = connectAll;
  }

  getStatus(): TransportStatus {
    return this.status;
  }

  getActiveTransportKind(): TransportKind | null {
    return this.activeTransport ? this.activeTransport.kind : null;
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  isStandbyMqttReady(): boolean {
    return this.standbyMqtt !== null;
  }

  // Transport discovery can find another lobby guest before the host.
  // Keep MQTT available until the session accepts a WebRTC hello.
  confirmWebRtcPeer(): void {
    if (this.activeTransport?.kind !== 'webrtc' || this.status !== 'connecting_webrtc') return;
    this.clearFallbackTimer();
    void this.teardownStandbyMqtt();
    this.setStatus('connected_webrtc');
  }

  onStandbyMqttChange(handler: (ready: boolean) => void): () => void {
    this.standbyMqttHandlers.add(handler);
    return () => this.standbyMqttHandlers.delete(handler);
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
    await this.teardownAllTransports();
    if (epoch !== this.connectionEpoch) {
      return;
    }

    this.setStatus('connecting_webrtc');
    // Keep both WebRTC and MQTT listening after room creation; only start the
    // fallback countdown once a peer is actually seen on MQTT.
    this.startStandbyMqtt(epoch);

    try {
      const factory = await this.resolveWebRtcFactory();
      if (epoch !== this.connectionEpoch || this.status !== 'connecting_webrtc') {
        return;
      }

      const transport = await factory({
        roomId: this.config.roomId,
        roomSecret: this.config.roomSecret,
        appId: this.config.webrtcAppId,
      });

      if (epoch !== this.connectionEpoch || this.status !== 'connecting_webrtc') {
        await transport.disconnect();
        return;
      }

      this.attachTransport(transport, epoch);
      if (this.pendingMqttPeers.size > 0) {
        this.startFallbackTimer(epoch);
      }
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
    await this.teardownStandbyMqtt();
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
    await this.teardownAllTransports();
    this.setStatus('disconnected');
  }

  private startStandbyMqtt(epoch: number): void {
    this.standbyMqttError = null;
    const promise = (async (): Promise<TransportAdapter | null> => {
      try {
        const factory = await this.resolveMqttFactory();
        if (
          epoch !== this.connectionEpoch ||
          (this.status !== 'connecting_webrtc' && this.status !== 'falling_back_mqtt')
        ) {
          return null;
        }

        const transport = await factory({
          roomId: this.config.roomId,
          roomSecret: this.config.roomSecret,
          brokers: this.config.mqttBrokers ?? DEFAULT_MQTT_BROKERS,
          connectAll: this.config.mqttConnectAll,
          brokerIndex: this.config.mqttBrokerIndex,
          connectTimeoutMs:
            this.config.mqttConnectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
          clientId: this.config.clientId,
        });

        if (
          epoch !== this.connectionEpoch ||
          (this.status !== 'connecting_webrtc' && this.status !== 'falling_back_mqtt')
        ) {
          await transport.disconnect();
          return null;
        }

        this.standbyMqtt = transport;
        const token = ++this.standbyMqttToken;
        // Continue buffering joins and leaves while WebRTC is shutting down.
        const isCurrent = (): boolean =>
          epoch === this.connectionEpoch &&
          token === this.standbyMqttToken;

        transport.onMessage((message, peerId) => {
          if (!isCurrent()) return;
          if (this.pendingMqttMessages.length >= 50) {
            this.pendingMqttMessages.shift();
          }
          this.pendingMqttMessages.push({ message, peerId });
          this.pendingMqttPeers.add(peerId);
          this.startFallbackTimer(epoch);
        });

        transport.onPeerJoin((peerId) => {
          if (!isCurrent()) return;
          this.pendingMqttPeers.add(peerId);
          this.startFallbackTimer(epoch);
        });

        transport.onPeerLeave((peerId) => {
          if (!isCurrent()) return;
          this.pendingMqttPeers.delete(peerId);
          this.pendingMqttMessages = this.pendingMqttMessages.filter(
            (entry) => entry.peerId !== peerId,
          );
          if (this.pendingMqttPeers.size === 0) {
            this.clearFallbackTimer();
          }
        });

        transport.onError((error) => {
          if (!isCurrent()) return;
          this.emitError(error);
        });

        this.emitStandbyMqtt(true);
        return transport;
      } catch (err) {
        if (epoch === this.connectionEpoch && this.status === 'connecting_webrtc') {
          const normalized = err instanceof Error ? err : new Error(String(err));
          this.standbyMqttError = normalized;
          this.emitError(normalized);
        }
        return null;
      }
    })();
    this.standbyMqttPromise = promise;
  }

  private startFallbackTimer(epoch: number): void {
    if (this.webrtcFallbackTimer !== null || this.status !== 'connecting_webrtc') {
      return;
    }
    const webrtcTimeoutMs = this.config.webrtcTimeoutMs ?? DEFAULT_WEBRTC_TIMEOUT_MS;
    this.webrtcFallbackTimer = setTimeout(() => {
      this.webrtcFallbackTimer = null;
      if (epoch !== this.connectionEpoch || this.status !== 'connecting_webrtc') {
        return;
      }
      void this.activateMqttFallback(epoch);
    }, webrtcTimeoutMs);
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
      let transport = this.standbyMqtt;
      if (!transport && this.standbyMqttPromise) {
        transport = await this.standbyMqttPromise;
      }
      if (epoch !== this.connectionEpoch) {
        if (transport && transport === this.standbyMqtt) {
          await this.teardownStandbyMqtt();
        } else if (transport) {
          await transport.disconnect();
        }
        return;
      }

      const bufferedPeers = [...this.pendingMqttPeers];
      const bufferedMessages = [...this.pendingMqttMessages];
      this.pendingMqttPeers.clear();
      this.pendingMqttMessages.length = 0;

      if (transport) {
        // Detach standby listeners before promoting to the active transport.
        const wasStandby = this.standbyMqtt !== null;
        this.standbyMqttToken += 1;
        this.standbyMqtt = null;
        this.standbyMqttPromise = null;
        if (wasStandby) this.emitStandbyMqtt(false);
      } else {
        if (this.standbyMqttError) {
          const err = this.standbyMqttError;
          this.standbyMqttError = null;
          this.standbyMqttPromise = null;
          throw err;
        }
        const factory = await this.resolveMqttFactory();
        if (epoch !== this.connectionEpoch) {
          return;
        }

        transport = await factory({
          roomId: this.config.roomId,
          roomSecret: this.config.roomSecret,
          brokers: this.config.mqttBrokers ?? DEFAULT_MQTT_BROKERS,
          connectAll: this.config.mqttConnectAll,
          brokerIndex: this.config.mqttBrokerIndex,
          connectTimeoutMs:
            this.config.mqttConnectTimeoutMs ?? DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
          clientId: this.config.clientId,
        });

        if (epoch !== this.connectionEpoch) {
          await transport.disconnect();
          return;
        }
      }

      const { peerJoined, messageReceived } = this.attachTransport(transport, epoch);
      this.setStatus('connected_mqtt');

      for (const peerId of bufferedPeers) {
        peerJoined(peerId);
      }
      for (const { message, peerId } of bufferedMessages) {
        messageReceived(message, peerId);
      }
    } catch (err) {
      if (epoch !== this.connectionEpoch) {
        return;
      }
      this.setStatus('error');
      this.emitError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private attachTransport(transport: TransportAdapter, epoch: number) {
    this.activeTransport = transport;
    const token = ++this.activeTransportToken;
    const isCurrent = () => epoch === this.connectionEpoch && token === this.activeTransportToken;
    // A reconnect can reuse a peer ID while a previous hello is still queued.
    const connections = new Map<string, symbol>();

    const messageReceived = (message: WireMessage, peerId: string) => {
      if (!isCurrent()) return;
      const connection = connections.get(peerId);
      const isCurrentPeer = () => isCurrent() && connection !== undefined && connections.get(peerId) === connection;
      for (const handler of this.messageHandlers) {
        handler(message, peerId, isCurrentPeer);
      }
    };

    const peerJoined = (peerId: string) => {
      if (!isCurrent()) return;
      connections.set(peerId, Symbol());
      for (const handler of this.peerJoinHandlers) {
        handler(peerId);
      }
    };

    transport.onMessage(messageReceived);
    transport.onPeerJoin(peerJoined);
    transport.onPeerLeave((peerId) => {
      if (!isCurrent()) return;
      connections.delete(peerId);
      for (const handler of this.peerLeaveHandlers) {
        handler(peerId);
      }
    });

    transport.onError((error) => {
      if (!isCurrent()) return;
      this.emitError(error);
    });
    return { peerJoined, messageReceived };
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

  private async teardownStandbyMqtt(): Promise<void> {
    this.standbyMqttToken += 1;
    this.pendingMqttPeers.clear();
    this.pendingMqttMessages.length = 0;
    this.standbyMqttPromise = null;
    this.standbyMqttError = null;
    const transport = this.standbyMqtt;
    this.standbyMqtt = null;
    if (transport) {
      this.emitStandbyMqtt(false);
      await transport.disconnect();
    }
  }

  private async teardownAllTransports(): Promise<void> {
    await Promise.all([this.teardownActiveTransport(), this.teardownStandbyMqtt()]);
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

  private emitStandbyMqtt(ready: boolean): void {
    for (const handler of this.standbyMqttHandlers) {
      handler(ready);
    }
  }

  private emitError(error: Error): void {
    for (const handler of this.errorHandlers) {
      handler(error);
    }
  }
}
