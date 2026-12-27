import {
  generateNonce,
  computeCommitHash,
} from '../game/crypto.ts';
import {
  createInitialGameState,
} from '../game/engine.ts';
import {
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  CommitTamperError,
  GameRuleError,
  type PlayerAction,
  type GameState,
  type PlayerId,
  type RpsMove,
} from '../game/types.ts';
import {
  getUiCopy,
  SUPPORTED_LOCALES,
  formatHistoryEvent,
  getLocaleLabel,
  getMessages,
  isLocale,
  loadStoredLocale,
  saveStoredLocale,
  type Locale,
  type RuleErrorCode,
} from '../i18n/messages.ts';
import {
  buildInviteUrl,
  generateInviteQrSvg,
  generateRoomId,
  generateRoomSecret,
  parseInviteParams,
} from '../net/invite.ts';
import { NetworkManager } from '../net/manager.ts';
import { SyncController, generateClientId } from '../net/sync.ts';
import {
  DEFAULT_MQTT_BROKERS,
  DEFAULT_MQTT_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_TIMEOUT_MS,
  type TransportStatus,
} from '../net/types.ts';
import { button, countdownTag, escapeHtml, renderConnecting, renderHome, renderMatch, shapes, type Selection } from './views.ts';
import { getHelp } from '../i18n/help.ts';
import { githubIcon, icon } from './art.ts';
import { renderObjectSvg } from '../svg/sprites.ts';

interface PendingRpsSecret {
  round: number;
  move: RpsMove;
  nonce: string;
}

const DISCONNECT_TIMEOUT_MS = 30_000;
const RPS_PICK_TIMEOUT_MS = 60_000;
const TIP_ROTATE_MS = 6_000;

interface RoomSession {
  roomId: string;
  roomSecret: string;
  inviteUrl: string;
  qrSvg: string;
  network: NetworkManager;
  sync: SyncController;
  transportStatus: TransportStatus;
  webrtcTimeoutMs: number;
  freshHost: boolean;
  rejoining: boolean;
  started: boolean;
  connectMethod: 'WebRTC' | 'MQTT' | null;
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
  revealInFlight: boolean;
  pendingRps: PendingRpsSecret | null;
}

type Panel = 'menu' | 'history' | 'help' | 'rules' | 'debug' | 'leave' | 'invite' | 'join';

function getSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function roleStorageKey(roomId: string): string {
  return `wp_role:${roomId}`;
}

function clientStorageKey(roomId: string): string {
  return `wp_client:${roomId}`;
}

function pendingStorageKey(roomId: string, playerId: PlayerId): string {
  return `wp_pending:${roomId}:${playerId}`;
}

function startedStorageKey(roomId: string): string {
  return `wp_started:${roomId}`;
}

function loadStoredStarted(roomId: string): boolean {
  return getSessionStorage()?.getItem(startedStorageKey(roomId)) === '1';
}

function saveStoredStarted(roomId: string, started: boolean): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    if (started) storage.setItem(startedStorageKey(roomId), '1');
    else storage.removeItem(startedStorageKey(roomId));
  } catch {
    // Ignore storage errors
  }
}

function remainingSec(deadlineMs: number | null, now = Date.now()): number | null {
  return deadlineMs === null ? null : Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

function loadStoredRole(roomId: string): PlayerId | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  const val = storage.getItem(roleStorageKey(roomId));
  return val === 'P1' || val === 'P2' ? val : null;
}

function saveStoredRole(roomId: string, role: PlayerId): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(roleStorageKey(roomId), role);
  } catch {
    // Ignore storage errors
  }
}

function loadOrCreateClientId(roomId: string): string {
  const storage = getSessionStorage();
  if (storage) {
    const existing = storage.getItem(clientStorageKey(roomId));
    if (existing && existing.length >= 16) {
      return existing;
    }
  }
  const fresh = generateClientId(16);
  if (storage) {
    try {
      storage.setItem(clientStorageKey(roomId), fresh);
    } catch {
      // Ignore storage errors
    }
  }
  return fresh;
}

function loadPendingRps(roomId: string, playerId: PlayerId, expectedRound: number): PendingRpsSecret | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(pendingStorageKey(roomId, playerId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRpsSecret>;
    if (
      typeof parsed.round === 'number' &&
      parsed.round === expectedRound &&
      (parsed.move === 'rock' || parsed.move === 'paper' || parsed.move === 'scissors') &&
      typeof parsed.nonce === 'string' &&
      parsed.nonce.length >= 16
    ) {
      return {
        round: parsed.round,
        move: parsed.move,
        nonce: parsed.nonce,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function savePendingRps(roomId: string, playerId: PlayerId, secret: PendingRpsSecret | null): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const key = pendingStorageKey(roomId, playerId);
    if (secret === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(secret));
    }
  } catch {
    // Ignore storage errors
  }
}

function parseNetworkOverridesFromQuery(): {
  webrtcTimeoutMs: number;
  mqttConnectTimeoutMs: number;
  mqttBrokers: string[];
} {
  const params = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : new URLSearchParams();

  const rawTimeout = Number(params.get('webrtcTimeoutMs'));
  const webrtcTimeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 50
      ? Math.round(rawTimeout)
      : DEFAULT_WEBRTC_TIMEOUT_MS;

  const rawMqttTimeout = Number(params.get('mqttConnectTimeoutMs'));
  const mqttConnectTimeoutMs =
    Number.isFinite(rawMqttTimeout) && rawMqttTimeout >= 500
      ? Math.round(rawMqttTimeout)
      : DEFAULT_MQTT_CONNECT_TIMEOUT_MS;

  const rawBrokers = params.get('mqttBrokers') ?? '';
  const parsedBrokers = rawBrokers
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    webrtcTimeoutMs,
    mqttConnectTimeoutMs,
    mqttBrokers: parsedBrokers.length > 0 ? parsedBrokers : [...DEFAULT_MQTT_BROKERS],
  };
}

function classifyErrorCode(error: unknown): RuleErrorCode {
  if (error instanceof CommitTamperError) return 'CommitTamperError';
  if (error instanceof CastleIncompleteError) return 'CastleIncompleteError';
  if (error instanceof CastleAlreadyCompleteError) return 'CastleAlreadyCompleteError';
  if (error instanceof GameRuleError) return 'GameRuleError';
  if (error instanceof Error) {
    if (error.name === 'CommitTamperError') return 'CommitTamperError';
    if (error.name === 'CastleIncompleteError') return 'CastleIncompleteError';
    if (error.name === 'CastleAlreadyCompleteError') return 'CastleAlreadyCompleteError';
    if (error.name === 'GameRuleError') return 'GameRuleError';
  }
  return 'NetworkError';
}

export function mountApp(root: HTMLElement): () => void {
  const initialQuery = parseNetworkOverridesFromQuery();

  let locale: Locale = loadStoredLocale();
  let wobbleValue = 10; // 0..25 slider -> wobble = wobbleValue / 10
  let joinInputDraft = '';
  let webrtcTimeoutDraft = String(initialQuery.webrtcTimeoutMs);
  let mqttBrokersDraft = initialQuery.mqttBrokers.join(', ');
  const mqttConnectTimeoutMs = initialQuery.mqttConnectTimeoutMs;

  let selection: Selection = { mode: 'idle' };
  let panel: Panel | null = null;
  let loading = false;
  let submitting = false;
  let lastError = '';
  let errorCode: RuleErrorCode | null = null;
  let inviteCopied = false;
  let copiedResetTimer: ReturnType<typeof setTimeout> | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let session: RoomSession | null = null;
  let disposed = false;

  const portrait = window.matchMedia('(max-aspect-ratio: 1/1)');
  root.innerHTML = '<main class="sheet"></main><dialog aria-labelledby="panel-title"></dialog>';
  const sheet = root.querySelector('main')!;
  const dialog = root.querySelector('dialog')!;

  function setError(code: RuleErrorCode): void {
    lastError = code;
    errorCode = code;
    render();
  }

  function clearError(): void {
    errorCode = null;
  }

  async function maybeAutoReveal(currentSession: RoomSession): Promise<void> {
    if (disposed || session !== currentSession) return;
    const state = currentSession.sync.getState();
    const role = currentSession.sync.getLocalRole();

    if (state.status !== 'playing' || state.phase !== 'rps_reveal') {
      if (
        currentSession.pendingRps &&
        (currentSession.pendingRps.round < state.round ||
          (state.phase === 'action' && currentSession.pendingRps.round === state.round))
      ) {
        currentSession.pendingRps = null;
        savePendingRps(currentSession.roomId, role, null);
      }
      return;
    }

    if (state.reveals[role] !== null || currentSession.revealInFlight) {
      return;
    }

    let pending = currentSession.pendingRps;
    if (!pending || pending.round !== state.round) {
      pending = loadPendingRps(currentSession.roomId, role, state.round);
      currentSession.pendingRps = pending;
    }
    if (!pending) {
      return;
    }

    currentSession.revealInFlight = true;
    try {
      await currentSession.sync.submitLocalOp({
        type: 'rps_reveal',
        playerId: role,
        round: state.round,
        move: pending.move,
        nonce: pending.nonce,
      });
      currentSession.pendingRps = null;
      savePendingRps(currentSession.roomId, role, null);
    } catch (err) {
      if (session === currentSession) setError(classifyErrorCode(err));
    } finally {
      currentSession.revealInFlight = false;
      render();
    }
  }

  function isOffline(current: RoomSession): boolean {
    return current.greetedPeers.size === 0 || current.transportStatus === 'error';
  }

  function nextRandomTip(prev: number): number {
    const count = getHelp(locale).rules.length;
    if (count <= 1) return 0;
    return (prev + 1 + Math.floor(Math.random() * (count - 1))) % count;
  }

  function syncTimers(current: RoomSession, now = Date.now()): boolean {
    if (!current.started) {
      current.offlineDeadlineMs = null;
      current.offlineTimedOut = false;
      current.rpsDeadlineMs = null;
      current.rpsTimerKey = '';
      if (current.connectWaitingPeer && current.connectDeadlineMs !== null &&
          now >= current.connectDeadlineMs && !current.connectTimedOut) {
        current.connectTimedOut = true;
        return true;
      }
      if (!current.freshHost && current.transportStatus !== 'error' &&
          !current.connectTimedOut && now >= current.tipNextAtMs) {
        current.tipIndex = nextRandomTip(current.tipIndex);
        current.tipNextAtMs = now + TIP_ROTATE_MS;
        return true;
      }
      return false;
    }
    const state = current.sync.getState();
    if (state.status === 'finished') {
      current.offlineDeadlineMs = null;
      current.offlineTimedOut = false;
      current.rpsDeadlineMs = null;
      current.rpsTimerKey = '';
      return false;
    }
    if (isOffline(current)) {
      current.rpsDeadlineMs = null;
      current.rpsTimerKey = '';
      if (current.offlineDeadlineMs === null) {
        current.offlineDeadlineMs = now + DISCONNECT_TIMEOUT_MS;
        current.offlineTimedOut = false;
      } else if (!current.offlineTimedOut && now >= current.offlineDeadlineMs) {
        current.offlineTimedOut = true;
        return true;
      }
      return false;
    }
    current.offlineDeadlineMs = null;
    current.offlineTimedOut = false;
    const role = current.sync.getLocalRole();
    const other: PlayerId = role === 'P1' ? 'P2' : 'P1';
    if (
      state.phase !== 'rps_commit' ||
      state.commits[role] !== null ||
      state.commits[other] === null ||
      current.commitInFlight
    ) {
      current.rpsDeadlineMs = null;
      current.rpsTimerKey = '';
      return false;
    }
    const key = `${state.round}:${state.history.length}`;
    if (current.rpsTimerKey !== key || current.rpsDeadlineMs === null) {
      current.rpsTimerKey = key;
      current.rpsDeadlineMs = now + RPS_PICK_TIMEOUT_MS;
    } else if (now >= current.rpsDeadlineMs && !current.rpsForfeitInFlight) {
      void handleRpsForfeit(current, state.round);
    }
    return false;
  }

  function updateCountdowns(current: RoomSession, now = Date.now()): void {
    const deadlines: Record<string, number | null> = {
      connect: current.connectDeadlineMs,
      offline: current.offlineDeadlineMs,
      rps: current.rpsDeadlineMs,
    };
    for (const el of sheet.querySelectorAll<HTMLElement>('[data-countdown]')) {
      const kind = el.dataset.countdown ?? '';
      const sec = remainingSec(deadlines[kind] ?? null, now);
      el.textContent = sec && sec > 0 ? `${sec}s` : '';
    }
  }

  function ensureTickTimer(): void {
    if (tickTimer !== null) return;
    tickTimer = setInterval(() => {
      if (disposed || !session) {
        if (tickTimer !== null) {
          clearInterval(tickTimer);
          tickTimer = null;
        }
        return;
      }
      const now = Date.now();
      if (syncTimers(session, now)) render();
      else updateCountdowns(session, now);
    }, 500);
  }

  async function handleRpsForfeit(currentSession: RoomSession, round: number): Promise<void> {
    const state = currentSession.sync.getState();
    const role = currentSession.sync.getLocalRole();
    const other: PlayerId = role === 'P1' ? 'P2' : 'P1';
    if (
      disposed ||
      session !== currentSession ||
      isOffline(currentSession) ||
      currentSession.commitInFlight ||
      currentSession.rpsForfeitInFlight ||
      state.status !== 'playing' ||
      state.phase !== 'rps_commit' ||
      state.round !== round ||
      state.commits[role] !== null ||
      state.commits[other] === null
    ) {
      return;
    }
    currentSession.rpsForfeitInFlight = true;
    try {
      await currentSession.sync.submitLocalOp({
        type: 'rps_forfeit',
        playerId: role,
        round,
      });
    } catch (err) {
      if (session === currentSession) setError(classifyErrorCode(err));
    } finally {
      currentSession.rpsForfeitInFlight = false;
      if (!disposed && session === currentSession) render();
    }
  }

  async function teardownSession(): Promise<void> {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (!session) return;
    const prev = session;
    session = null;
    await prev.network.disconnect();
  }

  function getConfiguredNetworkSettings(): {
    webrtcTimeoutMs: number;
    mqttBrokers: string[];
  } {
    const parsedTimeout = Number(webrtcTimeoutDraft.trim());
    const webrtcTimeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout >= 50
        ? Math.round(parsedTimeout)
        : DEFAULT_WEBRTC_TIMEOUT_MS;

    const brokers = mqttBrokersDraft
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    return {
      webrtcTimeoutMs,
      mqttBrokers: brokers.length > 0 ? brokers : [...DEFAULT_MQTT_BROKERS],
    };
  }

  async function enterRoom(roomId: string, roomSecret: string, forcedRole?: PlayerId, freshHost = false): Promise<void> {
    if (loading) return;
    loading = true;
    clearError();
    lastError = '';
    inviteCopied = false;
    selection = { mode: 'idle' };
    closePanel();
    try {
      await startRoom(roomId, roomSecret, forcedRole, freshHost);
    } catch (error) {
      setError(classifyErrorCode(error));
    } finally {
      loading = false;
      render();
    }
  }

  async function startRoom(roomId: string, roomSecret: string, forcedRole?: PlayerId, freshHost = false): Promise<void> {
    clearError();
    const previous = teardownSession();
    render();
    await previous;

    const storedRole = forcedRole ?? loadStoredRole(roomId);
    const localRole: PlayerId = storedRole ?? 'P2';
    saveStoredRole(roomId, localRole);

    const clientId = loadOrCreateClientId(roomId);
    const baseUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}${window.location.pathname}${window.location.search}`
        : 'http://localhost/';
    const inviteUrl = buildInviteUrl(baseUrl, roomId, roomSecret);

    if (typeof window !== 'undefined') {
      const targetHash = `#room=${encodeURIComponent(roomId)}&k=${encodeURIComponent(roomSecret)}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}${targetHash}`,
        );
      }
    }

    let qrSvg = '';
    try {
      qrSvg = await generateInviteQrSvg(inviteUrl);
    } catch {
      qrSvg = '';
    }

    const netOpts = getConfiguredNetworkSettings();
    const initialState = createInitialGameState(roomId);

    // Late-bound reference filled synchronously below
    let activeSession!: RoomSession;

    const network = new NetworkManager({
      roomId,
      roomSecret,
      webrtcTimeoutMs: netOpts.webrtcTimeoutMs,
      mqttConnectTimeoutMs,
      mqttBrokers: netOpts.mqttBrokers,
      clientId,
    });

    const sync = new SyncController({
      initialState,
      localRole,
      localClientId: clientId,
      sendMessage: (msg) => network.send(msg),
      onRematchChange: () => {
        if (session === activeSession) render();
      },
      onStateChange: (nextState, nextHash) => {
        if (disposed || session !== activeSession) return;
        if (nextState.round === 1 && nextState.phase === 'rps_commit' &&
            !nextState.commits.P1 && !nextState.commits.P2) {
          activeSession.pendingRps = null;
          savePendingRps(roomId, sync.getLocalRole(), null);
          if (panel === 'history') closePanel();
          clearError();
        }
        activeSession.stateHash = nextHash;
        activeSession.syncReconciling = false;
        selection = { mode: 'idle' };
        render();
        void maybeAutoReveal(activeSession);
      },
      onRoleChange: (nextRole) => {
        if (disposed || session !== activeSession) return;
        saveStoredRole(roomId, nextRole);
        activeSession.pendingRps = null;
        savePendingRps(roomId, 'P1', null);
        savePendingRps(roomId, 'P2', null);
        const storage = getSessionStorage();
        if (storage) {
          const prefix = `wp_pending:${roomId}:`;
          for (let i = storage.length - 1; i >= 0; i -= 1) {
            const k = storage.key(i);
            if (k && k.startsWith(prefix)) {
              storage.removeItem(k);
            }
          }
        }
        selection = { mode: 'idle' };
        render();
      },
      onError: (err) => {
        if (disposed || session !== activeSession) return;
        if (err instanceof GameRuleError) {
          setError(classifyErrorCode(err));
        }
      },
    });

    const initialHash = await sync.init();
    const pendingRps = loadPendingRps(roomId, localRole, initialState.round);

    const now = Date.now();
    activeSession = {
      roomId,
      roomSecret,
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
      connectDeadlineMs: now + netOpts.webrtcTimeoutMs,
      connectWaitingPeer: false,
      connectTimedOut: false,
      offlineDeadlineMs: null,
      offlineTimedOut: false,
      rpsTimerKey: '',
      rpsDeadlineMs: null,
      rpsForfeitInFlight: false,
      tipIndex: Math.floor(Math.random() * getHelp(locale).rules.length),
      tipNextAtMs: now + TIP_ROTATE_MS,
      greetedPeers: new Set<string>(),
      syncReconciling: false,
      stateHash: initialHash,
      commitInFlight: false,
      revealInFlight: false,
      pendingRps,
    };

    network.onMessage((msg) => {
      if (disposed || session !== activeSession) return;
      if (msg.type === 'sync_state') {
        activeSession.syncReconciling = true;
        render();
      }
      void sync.handleIncomingMessage(msg).then(() => {
        if (disposed || session !== activeSession) return;
        if (activeSession.syncReconciling) {
          activeSession.syncReconciling = false;
          render();
        }
        void maybeAutoReveal(activeSession);
      });
    });

    network.onStatusChange((status) => {
      if (disposed || session !== activeSession) return;
      activeSession.transportStatus = status;
      const now = Date.now();
      if (status === 'connecting_webrtc') {
        activeSession.connectMethod = 'WebRTC';
        activeSession.connectDeadlineMs = now + activeSession.webrtcTimeoutMs;
        activeSession.connectWaitingPeer = false;
        activeSession.connectTimedOut = false;
      } else if (status === 'falling_back_mqtt') {
        activeSession.connectMethod = 'MQTT';
        activeSession.connectDeadlineMs = now + mqttConnectTimeoutMs;
        activeSession.connectWaitingPeer = false;
        activeSession.connectTimedOut = false;
      } else if (status === 'connected_mqtt') {
        activeSession.connectMethod = 'MQTT';
        activeSession.connectWaitingPeer = true;
        activeSession.connectDeadlineMs = activeSession.started ? null : now + DISCONNECT_TIMEOUT_MS;
        activeSession.connectTimedOut = false;
      } else if (status === 'connected_webrtc') {
        activeSession.connectMethod = 'WebRTC';
        activeSession.connectWaitingPeer = false;
        activeSession.connectDeadlineMs = null;
        activeSession.connectTimedOut = false;
      } else if (status === 'error') {
        activeSession.connectWaitingPeer = false;
        activeSession.connectDeadlineMs = null;
      }
      if (status === 'falling_back_mqtt' || status === 'connecting_webrtc' || status === 'error') {
        activeSession.greetedPeers.clear();
        sync.clearRematch();
      }
      if (status === 'error') {
        setError('NetworkError');
      }
      if (status === 'connected_mqtt') {
        void sync.onPeerConnected();
      }
      render();
    });

    network.onPeerJoin((peerId) => {
      if (disposed || session !== activeSession) return;
      activeSession.started = true;
      activeSession.connectTimedOut = false;
      activeSession.connectWaitingPeer = false;
      activeSession.connectDeadlineMs = null;
      activeSession.offlineDeadlineMs = null;
      activeSession.offlineTimedOut = false;
      saveStoredStarted(roomId, true);
      clearError();
      if (panel === 'invite' || panel === 'join') closePanel();
      if (!activeSession.greetedPeers.has(peerId)) {
        activeSession.greetedPeers.add(peerId);
        void sync.onPeerConnected();
      }
      render();
    });

    network.onPeerLeave((peerId) => {
      if (disposed || session !== activeSession) return;
      activeSession.greetedPeers.delete(peerId);
      if (!activeSession.greetedPeers.size) sync.clearRematch();
      render();
    });

    network.onError((error) => {
      // Keep transient transport failures in the report without exposing raw URLs or keys.
      if (session === activeSession) lastError = activeSession.transportStatus + ' ' + error.name;
    });

    if (disposed) return;
    session = activeSession;
    joinInputDraft = '';
    ensureTickTimer();
    render();
    void network.connect();
  }

  async function handleCreateRoom(): Promise<void> {
    const roomId = generateRoomId();
    const roomSecret = generateRoomSecret();
    await enterRoom(roomId, roomSecret, 'P1', true);
  }

  async function handleRematch(decision: 'request' | 'accept' | 'decline'): Promise<void> {
    const current = session;
    if (!current?.greetedPeers.size) return;
    clearError();
    try {
      await current.sync.respondToRematch(decision);
    } catch {
      if (session === current) setError('NetworkError');
    }
  }

  async function handleJoinRoom(): Promise<void> {
    const parsed = parseInviteParams(joinInputDraft);
    if (!parsed) {
      setError('InvalidInviteError');
      return;
    }
    const existingRole = loadStoredRole(parsed.roomId);
    await enterRoom(parsed.roomId, parsed.roomSecret, existingRole ?? 'P2');
  }

  async function handleCopyInvite(): Promise<void> {
    if (!session) return;
    const url = session.inviteUrl;
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const inputEl = root.querySelector<HTMLInputElement>('[data-testid="invite-url-input"]');
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
        if (typeof document.execCommand === 'function') {
          copied = document.execCommand('copy');
        }
      }
    }
    inviteCopied = copied;
    updateCopyLabel();
    if (copied) {
      if (copiedResetTimer !== null) {
        clearTimeout(copiedResetTimer);
      }
      copiedResetTimer = setTimeout(() => {
        inviteCopied = false;
        copiedResetTimer = null;
        if (!disposed) updateCopyLabel();
      }, 2000);
    }
  }

  async function handleRpsPick(move: RpsMove): Promise<void> {
    if (!session) return;
    const currentSession = session;
    const state = currentSession.sync.getState();
    const role = currentSession.sync.getLocalRole();
    if (
      currentSession.commitInFlight ||
      state.status !== 'playing' ||
      state.phase !== 'rps_commit' ||
      state.commits[role] !== null
    ) {
      return;
    }
    currentSession.commitInFlight = true;
    clearError();
    const nonce = generateNonce(16);
    const pending: PendingRpsSecret = {
      round: state.round,
      move,
      nonce,
    };
    currentSession.pendingRps = pending;
    savePendingRps(currentSession.roomId, role, pending);
    render();

    try {
      const commitHash = await computeCommitHash(state.roomId, state.round, role, move, nonce);
      await currentSession.sync.submitLocalOp({
        type: 'rps_commit',
        playerId: role,
        round: state.round,
        commitHash,
      });
      await maybeAutoReveal(currentSession);
    } catch (err) {
      if (session !== currentSession) return;
      const latestRole = currentSession.sync.getLocalRole();
      if (currentSession.sync.getState().commits[latestRole] === null) {
        currentSession.pendingRps = null;
        savePendingRps(currentSession.roomId, latestRole, null);
      }
      setError(classifyErrorCode(err));
    } finally {
      currentSession.commitInFlight = false;
      if (!disposed && session === currentSession) {
        render();
      }
    }
  }


  async function perform(action: PlayerAction): Promise<void> {
    if (!session || submitting) return;
    const current = session;
    submitting = true;
    clearError();
    try {
      await current.sync.submitLocalOp({ type: 'action', playerId: current.sync.getLocalRole(), action });
    } catch (err) {
      if (current === session) setError(classifyErrorCode(err));
    } finally {
      submitting = false;
    }
  }

  function updateCopyLabel(): void {
    const msg = getMessages(locale);
    const label = inviteCopied ? msg.copiedInvite : msg.copyInvite;
    const copy = root.querySelector<HTMLButtonElement>('[data-action="copy-invite"]');
    if (copy) {
      copy.innerHTML = icon(inviteCopied ? 'check' : 'link') + label;
      copy.ariaLabel = copy.title = label;
    }
  }

  function invitation(): string {
    if (!session) return '';
    const msg = getMessages(locale);
    return `<div class="invitation">
      ${session.qrSvg ? `<div class="qr" data-testid="invite-qr">${session.qrSvg}</div>` : ''}
      <p>${msg.inviteQrHint}</p>
      <input class="url" data-testid="invite-url-input" aria-label="${msg.copyInvite}" value="${escapeHtml(session.inviteUrl)}" readonly>
      ${button('copy-invite', inviteCopied ? msg.copiedInvite : msg.copyInvite, inviteCopied ? 'check' : 'link', 'primary')}
    </div>`;
  }

  // Only include fields safe for a player to paste into a bug report.
  function diagnostics(): string {
    const state = session?.sync.getState();
    return JSON.stringify({
      viewport: [innerWidth, innerHeight],
      language: locale,
      room: session?.roomId,
      role: session?.sync.getLocalRole(),
      transport: session?.transportStatus ?? 'disconnected',
      peers: session?.greetedPeers.size,
      round: state?.round,
      phase: state?.phase,
      rematch: state?.status === 'finished' ? session?.sync.getRematchStatus() : undefined,
      actions: state?.actionCount,
      pendingAction: state?.pendingActionPlayer,
      committed: state && [!!state.commits.P1, !!state.commits.P2],
      revealed: state && [!!state.reveals.P1, !!state.reveals.P2],
      selection: selection.mode,
      platform: navigator.userAgent,
      sync: session?.syncReconciling ? 'reconciling' : 'idle',
      stateHash: session?.stateHash,
      lastError: lastError || null,
    }, null, 2);
  }

  function debugContent(): string {
    const msg = getMessages(locale);
    const ui = getUiCopy(locale);
    return `<div class="stack">
      <pre data-testid="diagnostics">${escapeHtml(diagnostics())}</pre>
      ${button('copy-debug', ui.copyDebug, 'copy')}
      ${session ? button('switch-mqtt', msg.switchToMqtt) : ''}
      <label>WebRTC timeout (ms)
        <input type="number" min="50" step="100" data-field="webrtc-timeout" value="${escapeHtml(webrtcTimeoutDraft)}">
      </label>
      <label>MQTT WSS brokers
        <input data-field="mqtt-brokers" value="${escapeHtml(mqttBrokersDraft)}">
      </label>
    </div>`;
  }

  function panelContent(current: Panel): string {
    const msg = getMessages(locale);
    const ui = getUiCopy(locale);
    switch (current) {
      case 'menu':
        return `<div class="menu stack">
          <label>${icon('language')}${msg.languageLabel}
            <select data-testid="locale-select">${SUPPORTED_LOCALES.map(loc =>
              `<option value="${loc}"${loc === locale ? ' selected' : ''}>${getLocaleLabel(loc)}</option>`).join('')}</select>
          </label>
          ${button('help', ui.help, 'help', 'quiet')}
          ${session && inMatch() ? button('invite', ui.invite, 'link', 'quiet') : ''}
          <label>${icon('place')}${msg.wobbleLabel}
            <input id="wobble-slider" type="range" min="0" max="25" value="${wobbleValue}">
          </label>
          ${button('debug', ui.debug, 'debug', 'quiet')}
          ${session ? button('leave', ui.leaveRoom, 'leave', 'quiet danger') : ''}
        </div>`;
      case 'help':
      case 'rules': {
        const rules = current === 'rules';
        const sections = rules ? getHelp(locale).rules : getHelp(locale).howTo;
        return `<div class="tabs">
          ${button('help', ui.howToPlay, undefined, rules ? 'quiet' : 'current')}
          ${button('rules', msg.rulesHeading, undefined, rules ? 'current' : 'quiet')}
        </div>
        <ol class="guide">${sections.map(([name, text]) =>
          `<li><strong>${escapeHtml(name)}</strong><p>${escapeHtml(text)}</p></li>`).join('')}</ol>
        ${rules ? shapes.map(shape => `<div class="reference">${renderObjectSvg(shape, { width: 62, height: 56 })}
          <div><strong>${msg.objects[shape].name}</strong><p>${msg.objects[shape].shortDesc}</p></div></div>`).join('') : ''}`;
      }
      case 'debug': return debugContent();
      case 'join':
        return `<form class="stack">
          <input data-testid="join-url-input" aria-label="${ui.pasteInvite}" placeholder="${ui.pasteInvite}" value="${escapeHtml(joinInputDraft)}" autocomplete="off" autocapitalize="off" spellcheck="false">
          <div class="join-error" role="alert"></div>
          ${button('join-room', msg.joinRoom, 'join', 'primary')}
          ${button('create-room', ui.orCreate, undefined, 'quiet room-switch')}
        </form>`;
      case 'invite': return invitation();
      case 'leave':
        return `<p>${ui.leaveConfirm}</p><div class="row">${button('close', ui.cancel)}${button('home', ui.leaveRoom, 'leave', 'danger')}</div>`;
      case 'history': {
        const events = session?.sync.getState().history ?? [];
        return `<ol class="history" data-testid="history-log">${events.length ?
          [...events].reverse().map(ev => `<li>${escapeHtml(formatHistoryEvent(locale, ev))}</li>`).join('') :
          `<li>${msg.emptyLog}</li>`}</ol>`;
      }
    }
  }

  function openPanel(current: Panel): void {
    const msg = getMessages(locale);
    const ui = getUiCopy(locale);
    const titles: Record<Panel, string> = {
      menu: ui.menu, debug: ui.debug, help: ui.help, rules: ui.help, history: msg.battleLogHeading,
      invite: ui.inviteFriend, leave: ui.leaveRoom, join: msg.joinRoom,
    };
    panel = current;
    dialog.innerHTML = `<header>
      ${current === 'debug' ? button('menu', ui.back, 'back', 'icon-btn') : ''}
      <h2 id="panel-title">${titles[current]}</h2>${button('close', ui.close, 'close', 'icon-btn')}
    </header><div class="panel-body">${panelContent(current)}</div>`;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    if (current === 'join') dialog.querySelector('input')?.focus();
    if (current === 'debug') refreshDebug();
    if (current === 'rules' || current === 'help') {
      const active = dialog.querySelector<HTMLButtonElement>('.current');
      active?.setAttribute('aria-pressed', 'true');
      active?.focus({ preventScroll: true });
    }
  }

  function refreshDebug(): void {
    const output = dialog.querySelector('pre');
    if (output) output.textContent = diagnostics();
    const mqtt = dialog.querySelector<HTMLButtonElement>('[data-action="switch-mqtt"]');
    if (mqtt) mqtt.disabled = session?.transportStatus === 'connected_mqtt' || session?.transportStatus === 'falling_back_mqtt';
  }

  function closePanel(): void {
    if (panel === 'join') clearError();
    panel = null;
    dialog.close();
    dialog.replaceChildren();
  }

  function inMatch(): boolean {
    return session?.started ?? false;
  }

  function render(): void {
    if (disposed) return;
    const ui = getUiCopy(locale);
    document.documentElement.lang = locale;
    const errorBannerText = errorCode ? getMessages(locale).errors[errorCode] : '';
    const playing = inMatch();
    sheet.className = playing ? 'sheet match' : 'sheet lobby';
    const menu = button('menu', ui.menu, 'menu', 'icon-btn');
    let content: string;
    if (!session) {
      const github = `<a class="icon-btn" href="https://github.com/SodaWithoutSparkles/world-peace-game" target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub">${githubIcon()}</a>`;
      content = `<nav class="home-nav">${github}${menu}</nav>${renderHome(locale, loading)}`;
    } else if (!playing) {
      const now = Date.now();
      syncTimers(session, now);
      if (session.freshHost && !session.rejoining) {
        const statusLine = session.transportStatus === 'error'
          ? button('retry', ui.retry)
          : session.connectWaitingPeer
            ? `<p class="waiting-text" role="status">${ui.waiting}</p>`
            : `<p class="waiting-text" role="status">${ui.waiting}</p><p class="connect-meta">${ui.connectingVia.replace('{method}', session.connectMethod ?? 'WebRTC')}${countdownTag('connect', remainingSec(session.connectDeadlineMs, now))}</p>`;
        content = `<nav>${button('home', ui.back, 'back', 'icon-btn')}${menu}</nav>
          <section class="waiting"><h2>${ui.inviteFriend}</h2>
          ${invitation()}
          ${statusLine}
          ${button('join', ui.orJoin, undefined, 'quiet room-switch')}
          </section>`;
      } else {
        content = `<nav>${button('home', ui.back, 'back', 'icon-btn')}${menu}</nav>` + renderConnecting({
          locale,
          method: session.connectMethod,
          countdownSec: remainingSec(session.connectDeadlineMs, now),
          waitingPeer: session.connectWaitingPeer,
          failed: session.transportStatus === 'error',
          timedOut: session.connectTimedOut,
          tipIndex: session.tipIndex,
        });
      }
    } else {
      const now = Date.now();
      syncTimers(session, now);
      const state = session.sync.getState();
      const role = session.sync.getLocalRole();
      content = renderMatch({
        state, role, locale, selection, wobble: wobbleValue / 10, portrait: portrait.matches,
        committing: session.commitInFlight,
        rematch: session.sync.getRematchStatus(),
        canRetryReveal: !!session.pendingRps && !session.revealInFlight && !!errorBannerText,
        offline: isOffline(session),
        offlineCountdown: remainingSec(session.offlineDeadlineMs, now),
        offlineTimedOut: session.offlineTimedOut,
        rpsCountdown: remainingSec(session.rpsDeadlineMs, now),
      });
    }
    const alert = errorBannerText && panel !== 'join' ?
      `<div class="alert" role="alert">${escapeHtml(errorBannerText)}${button('dismiss-error', ui.close, 'close', 'icon-btn')}</div>` : '';
    sheet.innerHTML = content + alert;
    if (panel === 'debug') refreshDebug();
    if (panel === 'join') {
      const error = dialog.querySelector('.join-error');
      if (error) error.textContent = errorBannerText ?? '';
    }
  }


  function select(next: Selection): void {
    selection = next;
    render();
  }

  function onRootClick(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement | SVGElement>('[data-action]');
    if (!el) return;
    const { action, shape, move, objectId, slot } = el.dataset;
    switch (action) {
      case 'menu': case 'debug': case 'help': case 'rules': case 'history': case 'leave': case 'invite': case 'join':
        return openPanel(action);
      case 'close': return closePanel();
      case 'create-room': return void handleCreateRoom();
      case 'rematch': return void handleRematch('request');
      case 'accept-rematch': return void handleRematch('accept');
      case 'decline-rematch': return void handleRematch('decline');
      case 'join-room': return void handleJoinRoom();
      case 'copy-invite': return void handleCopyInvite();
      case 'home':
        closePanel();
        clearError();
        if (session) saveStoredStarted(session.roomId, false);
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        void teardownSession();
        render();
        return;
      case 'retry':
        clearError();
        if (session) {
          session.connectTimedOut = false;
          session.offlineTimedOut = false;
          session.offlineDeadlineMs = session.started ? Date.now() + DISCONNECT_TIMEOUT_MS : null;
          session.tipIndex = nextRandomTip(session.tipIndex);
          session.tipNextAtMs = Date.now() + TIP_ROTATE_MS;
          void session.network.connect();
        }
        return render();
      case 'next-tip':
        if (session) {
          session.tipIndex = nextRandomTip(session.tipIndex);
          session.tipNextAtMs = Date.now() + TIP_ROTATE_MS;
          render();
        }
        return;
      case 'copy-debug': {
        const report = dialog.querySelector('pre');
        if (!report) return;
        const selectReport = () => window.getSelection()?.selectAllChildren(report);
        if (!navigator.clipboard) return selectReport();
        void navigator.clipboard.writeText(report.textContent ?? '').then(() => {
          el.innerHTML = icon('check') + getUiCopy(locale).debugCopied;
        }, selectReport);
        return;
      }
      case 'switch-mqtt': return void session?.network.switchToMqtt();
      case 'dismiss-error':
        clearError();
        return render();
      case 'rps-move':
        if (move === 'rock' || move === 'paper' || move === 'scissors') void handleRpsPick(move);
        return;
      case 'manual-reveal':
        if (session) void maybeAutoReveal(session);
        return;
      case 'reset-selection':
        return select({ mode: selection.mode === 'place' ? 'picker' : selection.mode === 'target' ? 'attack' : 'idle' });
      case 'place-object': return select({ mode: 'picker' });
      case 'attack': return select({ mode: 'attack' });
      case 'upgrade-object': return select({ mode: 'upgrade' });
      case 'select-shape': {
        const choice = shapes.find(item => item === shape);
        if (choice) select({ mode: 'place', shape: choice });
        return;
      }
      case 'board-slot':
        if (selection.mode === 'place' && session && slot !== undefined) {
          const state = session.sync.getState();
          const seed = ((state.round * 977 + state.actionCount * 131 + Number(slot) * 43 + 73 * 17) % 89999) + 10000;
          void perform({ type: 'place_object', slot: Number(slot), objectType: selection.shape, seed });
        }
        return;
      case 'board-object':
        if (!objectId) return;
        if (selection.mode === 'upgrade') void perform({ type: 'upgrade_object', objectId });
        else if (selection.mode === 'attack') select({ mode: 'target', attacker: objectId });
        else if (selection.mode === 'target') {
          void perform({ type: 'attack', attackerObjectId: selection.attacker, targetObjectId: objectId });
        }
        return;
      case 'board-castle':
        if (selection.mode === 'target') return void perform({ type: 'attack', attackerObjectId: selection.attacker });
        return void perform({ type: 'build_castle' });
      case 'build-castle': return void perform({ type: 'build_castle' });
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!(event.target instanceof Element)) return;
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[role="button"]')) {
      event.preventDefault();
      if (!event.repeat) event.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    } else if (event.key === 'Escape' && !panel) {
      select({ mode: 'idle' });
    }
  }

  function onRootChange(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement && isLocale(target.value)) {
      locale = target.value;
      saveStoredLocale(locale);
      render();
      openPanel('menu');
    }
  }

  function onRootInput(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === 'wobble-slider') {
      wobbleValue = Number(target.value);
      render();
    } else if (target.matches('[data-testid="join-url-input"]')) {
      joinInputDraft = target.value;
    } else if (target.dataset.field === 'webrtc-timeout') {
      webrtcTimeoutDraft = target.value;
    } else if (target.dataset.field === 'mqtt-brokers') {
      mqttBrokersDraft = target.value;
    }
  }

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleJoinRoom();
  });
  dialog.addEventListener('cancel', closePanel);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) closePanel();
  });

  portrait.addEventListener('change', render);
  root.addEventListener('keydown', onKeyDown);

  function onHashChange(): void {
    if (typeof window === 'undefined') return;
    const parsed = parseInviteParams(window.location.hash);
    if (!parsed) return;
    if (session && session.roomId === parsed.roomId && session.roomSecret === parsed.roomSecret) {
      return;
    }
    const storedRole = loadStoredRole(parsed.roomId);
    void enterRoom(parsed.roomId, parsed.roomSecret, storedRole ?? 'P2');
  }

  root.addEventListener('click', onRootClick);
  root.addEventListener('change', onRootChange);
  root.addEventListener('input', onRootInput);
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange);
  }

  render();

  if (typeof window !== 'undefined') {
    const initialInvite = parseInviteParams(window.location.hash);
    if (initialInvite) {
      const storedRole = loadStoredRole(initialInvite.roomId);
      void enterRoom(initialInvite.roomId, initialInvite.roomSecret, storedRole ?? 'P2');
    }
  }

  return () => {
    disposed = true;
    closePanel();
    portrait.removeEventListener('change', render);
    root.removeEventListener('keydown', onKeyDown);
    if (copiedResetTimer !== null) {
      clearTimeout(copiedResetTimer);
      copiedResetTimer = null;
    }
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('change', onRootChange);
    root.removeEventListener('input', onRootInput);
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', onHashChange);
    }
    void teardownSession();
  };
}
