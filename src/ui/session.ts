import { createInitialGameState } from '../game/engine.ts';
import { GameRuleError, type PlayerId } from '../game/types.ts';
import type { RuleErrorCode } from '../i18n/messages.ts';
import { buildAttackFx, type AttackFx } from '../svg/attackFx.ts';
import { buildInviteUrl, generateInviteQrSvg } from '../net/invite.ts';
import type { LobbyListingState, PublicLobbyPublisher } from '../net/lobbyClient.ts';
import { NetworkManager } from '../net/manager.ts';
import { generateShortCode } from '../net/publicLobby.ts';
import { SyncController } from '../net/sync.ts';
import type { TransportFactories, TransportStatus } from '../net/types.ts';
import {
  classifyErrorCode,
  clearRoomPendingRps,
  loadOrCreateClientId,
  loadPendingRps,
  loadPublicPeer,
  loadStoredRole,
  loadStoredStarted,
  resolveConfiguredNetworkSettings,
  savePendingRps,
  savePublicPeer,
  saveStoredRole,
  saveStoredStarted,
  type PendingRpsSecret,
} from './storage.ts';
import { TIP_ROTATE_MS } from './timers.ts';

export interface RoomSession {
  roomId: string;
  roomSecret: string;
  shortCode: string;
  isPublic: boolean;
  lobbyPublisher: PublicLobbyPublisher | null;
  lobbyListing: LobbyListingState;
  lobbyPublishing: boolean;
  lobbyError: boolean;
  inviteUrl: string;
  qrSvg: string;
  network: NetworkManager;
  sync: SyncController;
  transportStatus: TransportStatus;
  webrtcTimeoutMs: number;
  freshHost: boolean;
  rejoining: boolean;
  started: boolean;
  connectMethod: 'WebRTC' | 'MQTT' | 'WebRTC + MQTT' | null;
  connectDeadlineMs: number | null;
  connectWaitingPeer: boolean;
  connectTimedOut: boolean;
  offlineDeadlineMs: number | null;
  offlineTimedOut: boolean;
  rpsTimerKey: string;
  rpsDeadlineMs: number | null;
  rpsForfeitInFlight: boolean;
  tipIndex: number;
  tipNextAtMs: number;
  greetedPeers: Set<string>;
  syncReconciling: boolean;
  stateHash: string;
  commitInFlight: boolean;
  revealInFlight: PendingRpsSecret | null;
  pendingRps: PendingRpsSecret | null;
}

export interface CreateRoomSessionOptions {
  roomId: string;
  roomSecret: string;
  forcedRole?: PlayerId;
  freshHost: boolean;
  isPublic?: boolean;
  webrtcTimeoutDraft: string;
  mqttBrokersDraft: string;
  mqttConnectTimeoutMs: number;
  transportFactories?: TransportFactories;
  tipCount: number;
  isActive: (candidate: RoomSession) => boolean;
  onRender: () => void;
  onAutoReveal: (candidate: RoomSession) => void;
  onResetSelection: () => void;
  onAttackFx: (fx: AttackFx) => void;
  onMatchReset: () => void;
  onPeerJoinedRoom: () => void;
  onError: (code: RuleErrorCode) => void;
  onClearError: () => void;
  onLastError: (message: string) => void;
}

export async function createRoomSession(opts: CreateRoomSessionOptions): Promise<RoomSession> {
  const { roomId, roomSecret, freshHost, mqttConnectTimeoutMs } = opts;
  const storedRole = opts.forcedRole ?? loadStoredRole(roomId);
  const localRole: PlayerId = storedRole ?? 'P2';
  saveStoredRole(roomId, localRole);

  const clientId = loadOrCreateClientId(roomId);
  const storedPeer = loadPublicPeer(roomId);
  const isPublic = opts.isPublic === true || storedPeer !== null;
  if (isPublic && storedPeer === null) savePublicPeer(roomId);
  const baseUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}${window.location.search}`
      : 'http://localhost/';
  const inviteUrl = buildInviteUrl(baseUrl, roomId, roomSecret);

  if (typeof window !== 'undefined') {
    const targetUrl = new URL(inviteUrl);
    const targetPath = `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== targetPath) {
      window.history.replaceState(null, '', targetPath);
    }
  }

  let qrSvg = '';
  try {
    qrSvg = await generateInviteQrSvg(inviteUrl);
  } catch {
    qrSvg = '';
  }

  const netOpts = resolveConfiguredNetworkSettings(opts.webrtcTimeoutDraft, opts.mqttBrokersDraft);
  const initialState = createInitialGameState(roomId);
  let prevState = initialState;

  // Late-bound reference filled synchronously below before any callback fires.
  let activeSession!: RoomSession;
  let awaitingSync = false;

  const network = new NetworkManager({
    factories: opts.transportFactories,
    roomId,
    roomSecret,
    webrtcTimeoutMs: netOpts.webrtcTimeoutMs,
    mqttConnectTimeoutMs,
    mqttBrokers: netOpts.mqttBrokers,
    mqttConnectAll: netOpts.mqttConnectAll,
    clientId,
  });

  const sync = new SyncController({
    initialState,
    localRole,
    localClientId: clientId,
    strictPeerLock: isPublic,
    storedPeerClientId: storedPeer || undefined,
    sendMessage: (msg) => network.send(msg),
    onRematchChange: () => {
      if (opts.isActive(activeSession)) opts.onRender();
    },
    onStateChange: (nextState, nextHash, op) => {
      if (!opts.isActive(activeSession)) return;
      const fx = op ? buildAttackFx(prevState, nextState, op) : null;
      const wasRevealing = prevState.phase === 'rps_reveal';
      prevState = nextState;
      if (fx) opts.onAttackFx(fx);
      const localRoleNow = sync.getLocalRole();
      if (
        activeSession.pendingRps &&
        (activeSession.pendingRps.round !== nextState.round ||
          nextState.phase === 'action' ||
          nextState.phase === 'finished' ||
          (nextState.phase === 'rps_commit' &&
            nextState.commits[localRoleNow] === null && !activeSession.commitInFlight))
      ) {
        activeSession.pendingRps = null;
        // A locally resolved round doesn't prove our reveal reached the peer.
        // Retain one recovery secret across reload until replaced by the next pick.
        if (!wasRevealing) savePendingRps(roomId, localRoleNow, null);
      }
      if (
        nextState.round === 1 &&
        nextState.phase === 'rps_commit' &&
        !nextState.commits.P1 &&
        !nextState.commits.P2
      ) {
        activeSession.pendingRps = null;
        savePendingRps(roomId, localRoleNow, null);
        opts.onMatchReset();
        opts.onClearError();
      }
      activeSession.stateHash = nextHash;
      activeSession.syncReconciling = awaitingSync;
      opts.onResetSelection();
      opts.onRender();
      opts.onAutoReveal(activeSession);
    },
    onRoleChange: (nextRole) => {
      if (!opts.isActive(activeSession)) return;
      saveStoredRole(roomId, nextRole);
      activeSession.pendingRps = null;
      clearRoomPendingRps(roomId);
      opts.onResetSelection();
      opts.onRender();
    },
    onError: (err) => {
      if (!opts.isActive(activeSession)) return;
      if (err instanceof GameRuleError) {
        opts.onError(classifyErrorCode(err));
      }
    },
  });

  const initialHash = await sync.init();
  const pendingRps = loadPendingRps(roomId, localRole, initialState.round);

  const now = Date.now();
  activeSession = {
    roomId,
    roomSecret,
    shortCode: generateShortCode(),
    isPublic,
    lobbyPublisher: null,
    lobbyListing: { seq: 0, createdAt: 0 },
    lobbyPublishing: false,
    lobbyError: false,
    inviteUrl,
    qrSvg,
    network,
    sync,
    transportStatus: 'disconnected',
    webrtcTimeoutMs: netOpts.webrtcTimeoutMs,
    freshHost,
    rejoining: !freshHost && loadStoredStarted(roomId),
    started: false,
    connectMethod: 'WebRTC',
    connectDeadlineMs: null,
    connectWaitingPeer: false,
    connectTimedOut: false,
    offlineDeadlineMs: null,
    offlineTimedOut: false,
    rpsTimerKey: '',
    rpsDeadlineMs: null,
    rpsForfeitInFlight: false,
    tipIndex: Math.floor(Math.random() * opts.tipCount),
    tipNextAtMs: now + TIP_ROTATE_MS,
    greetedPeers: new Set<string>(),
    syncReconciling: false,
    stateHash: initialHash,
    commitInFlight: false,
    revealInFlight: null,
    pendingRps,
  };

  network.onMessage((msg, peerId, isCurrentPeer) => {
    if (!opts.isActive(activeSession)) return;
    if (msg.type === 'sync_state') {
      activeSession.syncReconciling = true;
      opts.onRender();
    }
    const isCurrent = () => opts.isActive(activeSession) && isCurrentPeer();
    void sync.handleIncomingMessage(msg, (needsSync) => admitPeer(peerId, needsSync), isCurrent).then((synced) => {
      if (!opts.isActive(activeSession)) return;
      if (msg.type === 'sync_state') {
        if (synced) {
          awaitingSync = false;
          activeSession.syncReconciling = false;
          if (activeSession.greetedPeers.size > 0) markStarted();
        } else {
          activeSession.syncReconciling = awaitingSync;
        }
        opts.onRender();
      }
      opts.onAutoReveal(activeSession);
    });
  });

  network.onStatusChange((status) => {
    if (!opts.isActive(activeSession)) return;
    activeSession.transportStatus = status;
    if (freshHost) {
      activeSession.connectDeadlineMs = status === 'falling_back_mqtt' ? Date.now() + mqttConnectTimeoutMs : null;
    }
    if (status === 'connecting_webrtc') {
      activeSession.connectMethod = network.isStandbyMqttReady() ? 'WebRTC + MQTT' : 'WebRTC';
      activeSession.connectWaitingPeer = false;
    } else if (status === 'falling_back_mqtt') {
      activeSession.connectMethod = 'MQTT';
      activeSession.connectWaitingPeer = false;
    } else if (status === 'connected_mqtt') {
      activeSession.connectMethod = 'MQTT';
      activeSession.connectWaitingPeer = true;
    } else if (status === 'connected_webrtc') {
      activeSession.connectMethod = 'WebRTC';
      activeSession.connectWaitingPeer = false;
    } else if (status === 'error') {
      activeSession.connectWaitingPeer = false;
      activeSession.connectDeadlineMs = null;
    }
    if (status === 'falling_back_mqtt' || status === 'connecting_webrtc' || status === 'error') {
      activeSession.greetedPeers.clear();
      awaitingSync = false;
      activeSession.syncReconciling = false;
      sync.clearRematch();
    }
    if (status === 'error') {
      opts.onError('NetworkError');
    }
    if (status === 'connected_mqtt') {
      void sync.onPeerConnected();
    }
    opts.onRender();
  });

  network.onStandbyMqttChange((ready) => {
    if (!opts.isActive(activeSession) || activeSession.transportStatus !== 'connecting_webrtc') {
      return;
    }
    activeSession.connectMethod = ready ? 'WebRTC + MQTT' : 'WebRTC';
    opts.onRender();
  });

  network.onPeerJoin(() => {
    if (!opts.isActive(activeSession)) return;
    void sync.onPeerConnected();
  });

  function markStarted(): void {
    if (activeSession.started) return;
    activeSession.started = true;
    activeSession.connectTimedOut = false;
    activeSession.connectWaitingPeer = false;
    activeSession.connectDeadlineMs = null;
    activeSession.offlineDeadlineMs = null;
    activeSession.offlineTimedOut = false;
    saveStoredStarted(roomId, true);
    opts.onClearError();
    opts.onPeerJoinedRoom();
  }

  function admitPeer(peerId: string, needsSync = false): void {
    if (activeSession.greetedPeers.has(peerId)) {
      if (needsSync) {
        awaitingSync = true;
        activeSession.syncReconciling = true;
        opts.onRender();
      } else if (!activeSession.started) {
        awaitingSync = false;
        activeSession.syncReconciling = false;
        markStarted();
        opts.onRender();
      }
      return;
    }
    activeSession.greetedPeers.add(peerId);
    network.confirmWebRtcPeer();
    const peerClientId = sync.getPeerClientId();
    if (peerClientId) {
      activeSession.isPublic = true;
      savePublicPeer(roomId, peerClientId);
    }
    if (activeSession.lobbyPublisher) {
      const pub = activeSession.lobbyPublisher;
      activeSession.lobbyPublisher = null;
      activeSession.lobbyPublishing = false;
      activeSession.lobbyError = false;
      void pub.unpublish();
    }
    // Wait for sync_state before unlocking play when the peer's hello differs,
    // so a reloaded tab cannot overwrite its saved RPS nonce.
    if (needsSync) {
      awaitingSync = true;
      activeSession.syncReconciling = true;
      opts.onRender();
      return;
    }
    awaitingSync = false;
    activeSession.syncReconciling = false;
    markStarted();
    opts.onRender();
  }

  network.onPeerLeave((peerId) => {
    if (!opts.isActive(activeSession)) return;
    if (!activeSession.greetedPeers.delete(peerId)) return;
    if (!activeSession.greetedPeers.size) sync.clearRematch();
    opts.onRender();
  });

  network.onError((error) => {
    // Keep transient transport failures in the report without exposing raw URLs or keys.
    if (opts.isActive(activeSession)) opts.onLastError(activeSession.transportStatus + ' ' + error.name);
  });

  return activeSession;
}
