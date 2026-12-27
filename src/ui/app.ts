import {
  generateNonce,
  computeCommitHash,
} from '../game/crypto.ts';
import {
  createInitialGameState,
} from '../game/engine.ts';
import {
  CASTLE_CHARS,
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  CommitTamperError,
  GameRuleError,
  MAX_OBJECTS_PER_PLAYER,
  type BattleObject,
  type GameState,
  type ObjectType,
  type PlayerId,
  type RpsMove,
} from '../game/types.ts';
import {
  DEFAULT_LOCALE,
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
import {
  P1_COLOR,
  P2_COLOR,
  renderBattlefieldSvg,
  renderLogoSvg,
  renderObjectSvg,
} from '../svg/sprites.ts';

interface PendingRpsSecret {
  round: number;
  move: RpsMove;
  nonce: string;
}

interface RoomSession {
  roomId: string;
  roomSecret: string;
  inviteUrl: string;
  qrSvg: string;
  network: NetworkManager;
  sync: SyncController;
  transportStatus: TransportStatus;
  peerCount: number;
  greetedPeers: Set<string>;
  syncReconciling: boolean;
  stateHash: string;
  commitInFlight: boolean;
  revealInFlight: boolean;
  pendingRps: PendingRpsSecret | null;
}

const OBJECT_TYPES: readonly ObjectType[] = ['wall', 'shield', 'gun', 'bomb'];

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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

function getOpponentId(role: PlayerId): PlayerId {
  return role === 'P1' ? 'P2' : 'P1';
}

function getActiveDefenses(objects: readonly BattleObject[]): BattleObject[] {
  return objects.filter(
    (obj) => (obj.type === 'wall' || obj.type === 'shield') && obj.hp !== null && obj.hp > 0,
  );
}

function getOffensiveObjects(objects: readonly BattleObject[]): BattleObject[] {
  return objects.filter((obj) => obj.type === 'gun' || obj.type === 'bomb');
}

function getOpenSlots(objects: readonly BattleObject[]): number[] {
  const occupied = new Set(objects.map((o) => o.slot));
  const open: number[] = [];
  for (let i = 0; i < MAX_OBJECTS_PER_PLAYER; i += 1) {
    if (!occupied.has(i)) {
      open.push(i);
    }
  }
  return open;
}

export function mountApp(root: HTMLElement): () => void {
  const initialQuery = parseNetworkOverridesFromQuery();

  let locale: Locale = loadStoredLocale();
  let wobbleValue = 10; // 0..25 slider -> wobble = wobbleValue / 10
  let previewSeed = 73;
  let joinInputDraft = '';
  let webrtcTimeoutDraft = String(initialQuery.webrtcTimeoutMs);
  let mqttBrokersDraft = initialQuery.mqttBrokers.join(', ');
  let mqttConnectTimeoutMs = initialQuery.mqttConnectTimeoutMs;

  let selectedShape: ObjectType = 'wall';
  let selectedSlot = 0;
  let selectedUpgradeId = '';
  let selectedAttackerId = '';
  let selectedTargetId = '';

  let errorBannerText: string | null = null;
  let inviteCopied = false;
  let copiedResetTimer: ReturnType<typeof setTimeout> | null = null;
  let session: RoomSession | null = null;
  let disposed = false;

  const standbyState: GameState = createInitialGameState('standby');

  function getCurrentState(): GameState {
    return session ? session.sync.getState() : standbyState;
  }

  function getLocalRole(): PlayerId {
    return session ? session.sync.getLocalRole() : 'P1';
  }

  function syncSelectionsWithState(state: GameState, localRole: PlayerId): void {
    const localPlayer = state.players[localRole];
    const opponent = state.players[getOpponentId(localRole)];

    const openSlots = getOpenSlots(localPlayer.objects);
    if (openSlots.length > 0 && !openSlots.includes(selectedSlot)) {
      selectedSlot = openSlots[0];
    }

    const upgradeable = localPlayer.objects.filter((o) => o.level < 3);
    if (upgradeable.length > 0 && !upgradeable.some((o) => o.id === selectedUpgradeId)) {
      selectedUpgradeId = upgradeable[0].id;
    } else if (upgradeable.length === 0) {
      selectedUpgradeId = '';
    }

    const attackers = getOffensiveObjects(localPlayer.objects);
    if (attackers.length > 0 && !attackers.some((o) => o.id === selectedAttackerId)) {
      selectedAttackerId = attackers[0].id;
    } else if (attackers.length === 0) {
      selectedAttackerId = '';
    }

    const defenses = getActiveDefenses(opponent.objects);
    if (defenses.length > 0) {
      if (!defenses.some((d) => d.id === selectedTargetId)) {
        selectedTargetId = defenses[0].id;
      }
    } else {
      selectedTargetId = 'castle';
    }
  }

  function setError(codeOrText: RuleErrorCode | string, isCode = true): void {
    if (isCode) {
      const msg = getMessages(locale);
      errorBannerText = msg.errors[codeOrText as RuleErrorCode] ?? String(codeOrText);
    } else {
      errorBannerText = codeOrText;
    }
    render();
  }

  function clearError(): void {
    errorBannerText = null;
  }

  async function maybeAutoReveal(currentSession: RoomSession): Promise<void> {
    if (disposed || session !== currentSession) return;
    const state = currentSession.sync.getState();
    const role = currentSession.sync.getLocalRole();

    if (state.status !== 'playing' || state.phase !== 'rps_reveal') {
      if (currentSession.pendingRps && currentSession.pendingRps.round < state.round) {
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
      setError(classifyErrorCode(err), true);
    } finally {
      currentSession.revealInFlight = false;
      render();
    }
  }

  async function teardownSession(): Promise<void> {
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

  async function enterRoom(roomId: string, roomSecret: string, forcedRole?: PlayerId): Promise<void> {
    clearError();
    await teardownSession();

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
      onStateChange: (nextState, nextHash) => {
        if (disposed || session !== activeSession) return;
        activeSession.stateHash = nextHash;
        activeSession.syncReconciling = false;
        syncSelectionsWithState(nextState, sync.getLocalRole());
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
        syncSelectionsWithState(sync.getState(), nextRole);
        render();
      },
      onError: (err) => {
        if (disposed || session !== activeSession) return;
        if (err instanceof GameRuleError) {
          setError(classifyErrorCode(err), true);
        }
      },
    });

    const initialHash = await sync.init();
    const pendingRps = loadPendingRps(roomId, localRole, initialState.round);

    activeSession = {
      roomId,
      roomSecret,
      inviteUrl,
      qrSvg,
      network,
      sync,
      transportStatus: 'disconnected',
      peerCount: 0,
      greetedPeers: new Set<string>(),
      syncReconciling: false,
      stateHash: initialHash,
      commitInFlight: false,
      revealInFlight: false,
      pendingRps,
    };

    network.onMessage((msg) => {
      if (disposed || session !== activeSession) return;
      if (msg.type === 'sync_request') {
        activeSession.syncReconciling = true;
        render();
      }
      void sync.handleIncomingMessage(msg).then(() => {
        if (disposed || session !== activeSession) return;
        void maybeAutoReveal(activeSession);
      });
    });

    network.onStatusChange((status) => {
      if (disposed || session !== activeSession) return;
      activeSession.transportStatus = status;
      if (status === 'error') {
        setError('NetworkError', true);
      }
      if (status === 'connected_mqtt') {
        void sync.onPeerConnected();
      }
      render();
    });

    network.onPeerJoin((peerId) => {
      if (disposed || session !== activeSession) return;
      activeSession.peerCount += 1;
      if (!activeSession.greetedPeers.has(peerId)) {
        activeSession.greetedPeers.add(peerId);
        void sync.onPeerConnected();
      }
      render();
    });

    network.onPeerLeave(() => {
      if (disposed || session !== activeSession) return;
      activeSession.peerCount = Math.max(0, activeSession.peerCount - 1);
      render();
    });

    network.onError(() => {
      // Surface critical transport failure via status change; keep transient WebRTC probe noise quiet.
    });

    session = activeSession;
    syncSelectionsWithState(initialState, localRole);
    render();
    void network.connect();
  }

  async function handleCreateRoom(): Promise<void> {
    const roomId = generateRoomId();
    const roomSecret = generateRoomSecret();
    await enterRoom(roomId, roomSecret, 'P1');
  }

  async function handleJoinRoom(): Promise<void> {
    const parsed = parseInviteParams(joinInputDraft);
    if (!parsed) {
      setError('InvalidInviteError', true);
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
    if (copied) {
      if (copiedResetTimer !== null) {
        clearTimeout(copiedResetTimer);
      }
      copiedResetTimer = setTimeout(() => {
        inviteCopied = false;
        copiedResetTimer = null;
        if (!disposed) render();
      }, 2000);
      render();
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
      const latestRole = currentSession.sync.getLocalRole();
      if (currentSession.sync.getState().commits[latestRole] === null) {
        currentSession.pendingRps = null;
        savePendingRps(currentSession.roomId, latestRole, null);
      }
      setError(classifyErrorCode(err), true);
    } finally {
      currentSession.commitInFlight = false;
      if (!disposed && session === currentSession) {
        render();
      }
    }
  }

  async function handleBuildCastle(): Promise<void> {
    if (!session) return;
    clearError();
    const role = session.sync.getLocalRole();
    try {
      await session.sync.submitLocalOp({
        type: 'action',
        playerId: role,
        action: { type: 'build_castle' },
      });
    } catch (err) {
      setError(classifyErrorCode(err), true);
    }
  }

  async function handlePlaceObject(): Promise<void> {
    if (!session) return;
    clearError();
    const state = session.sync.getState();
    const role = session.sync.getLocalRole();
    const openSlots = getOpenSlots(state.players[role].objects);
    const slot = openSlots.includes(selectedSlot) ? selectedSlot : (openSlots[0] ?? 0);
    const seed = ((state.round * 977 + state.actionCount * 131 + slot * 43 + previewSeed * 17) % 89999) + 10000;

    try {
      await session.sync.submitLocalOp({
        type: 'action',
        playerId: role,
        action: {
          type: 'place_object',
          objectType: selectedShape,
          slot,
          seed,
        },
      });
    } catch (err) {
      setError(classifyErrorCode(err), true);
    }
  }

  async function handleUpgradeObject(): Promise<void> {
    if (!session || !selectedUpgradeId) return;
    clearError();
    const role = session.sync.getLocalRole();
    try {
      await session.sync.submitLocalOp({
        type: 'action',
        playerId: role,
        action: {
          type: 'upgrade_object',
          objectId: selectedUpgradeId,
        },
      });
    } catch (err) {
      setError(classifyErrorCode(err), true);
    }
  }

  async function handleAttack(): Promise<void> {
    if (!session || !selectedAttackerId) return;
    clearError();
    const state = session.sync.getState();
    const role = session.sync.getLocalRole();
    const opponent = state.players[getOpponentId(role)];
    const defenses = getActiveDefenses(opponent.objects);
    const targetObjectId =
      defenses.length > 0
        ? (defenses.some((d) => d.id === selectedTargetId) ? selectedTargetId : defenses[0].id)
        : undefined;

    try {
      await session.sync.submitLocalOp({
        type: 'action',
        playerId: role,
        action: {
          type: 'attack',
          attackerObjectId: selectedAttackerId,
          targetObjectId,
        },
      });
    } catch (err) {
      setError(classifyErrorCode(err), true);
    }
  }

  function renderPlayerSummaryCard(playerId: PlayerId, state: GameState, localRole: PlayerId): string {
    const msg = getMessages(locale);
    const player = state.players[playerId];
    const isLocal = Boolean(session) && playerId === localRole;
    const badgeLabel = isLocal ? msg.youBadge : msg.opponentBadge;
    const colorClass = playerId === 'P1' ? 'p1' : 'p2';
    const hp = player.castle.hp;
    const built = player.castle.charsBuilt;

    const charsHtml = CASTLE_CHARS.map((ch, idx) => {
      const isBuilt = idx < built;
      const isDamaged = isBuilt && idx >= hp;
      const classes = [
        'castle-char-box',
        isBuilt ? 'castle-char-box--built' : '',
        isDamaged || (player.castle.destroyed && idx === 0) ? 'castle-char-box--damaged' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<span class="${classes}">${isBuilt ? ch : '·'}</span>`;
    }).join('');

    return `
      <div class="player-summary-card player-summary-card--${colorClass}">
        <div class="player-summary-head">
          <span style="display:inline-flex;align-items:center;gap:6px;color:${playerId === 'P1' ? P1_COLOR : P2_COLOR}">
            <span class="ink-dot ink-dot--${colorClass}"></span>
            ${escapeHtml(msg.playerNames[playerId])}
          </span>
          ${session ? `<span class="stamp-badge stamp-badge--${colorClass}">${escapeHtml(badgeLabel)}</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <div class="castle-chars-strip" aria-label="${escapeHtml(msg.castleCharsLabel)}">${charsHtml}</div>
          <span class="mono-code">${escapeHtml(msg.castleHpLabel)}: ${player.castle.destroyed ? escapeHtml(msg.castleDestroyedLabel) : `${hp}/${built}`}</span>
        </div>
      </div>
    `;
  }

  function render(): void {
    const msg = getMessages(locale);
    const state = getCurrentState();
    const localRole = getLocalRole();
    const opponentRole = getOpponentId(localRole);
    const wobble = wobbleValue / 10;
    const activeRoom = session !== null;
    const transportStatus: TransportStatus = session ? session.transportStatus : 'disconnected';

    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }

    const localPlayer = state.players[localRole];
    const opponentPlayer = state.players[opponentRole];
    const isMyActionTurn =
      activeRoom &&
      state.status === 'playing' &&
      state.phase === 'action' &&
      state.pendingActionPlayer === localRole;
    const castleComplete = localPlayer.castle.charsBuilt >= 4;
    const openSlots = getOpenSlots(localPlayer.objects);
    const upgradeableObjs = localPlayer.objects.filter((o) => o.level < 3);
    const offensiveObjs = getOffensiveObjects(localPlayer.objects);
    const opponentDefenses = getActiveDefenses(opponentPlayer.objects);

    const canCommitRps =
      session !== null &&
      state.status === 'playing' &&
      state.phase === 'rps_commit' &&
      state.commits[localRole] === null &&
      !session.commitInFlight;

    const showManualRevealFallback =
      activeRoom &&
      state.status === 'playing' &&
      state.phase === 'rps_reveal' &&
      state.reveals[localRole] === null &&
      session?.pendingRps !== null;

    const transportBadgeTone =
      transportStatus === 'connected_webrtc' || transportStatus === 'connected_mqtt'
        ? 'stamp-badge--ok'
        : transportStatus === 'error'
          ? 'stamp-badge--err'
          : transportStatus === 'connecting_webrtc' || transportStatus === 'falling_back_mqtt'
            ? 'stamp-badge--warn'
            : 'stamp-badge--neutral';

    const localeOptions = SUPPORTED_LOCALES.map(
      (loc) =>
        `<option value="${loc}"${loc === locale ? ' selected' : ''}>${escapeHtml(getLocaleLabel(loc))}</option>`,
    ).join('');

    const winnerBannerHtml =
      state.status === 'finished' && state.winner
        ? (() => {
            const didWin = activeRoom ? state.winner === localRole : state.winner === 'P1';
            const headline = didWin ? msg.victoryBanner : msg.defeatBanner;
            return `
              <div class="winner-banner ${didWin ? 'winner-banner--victory' : ''}" data-testid="winner-banner" role="status">
                <div class="winner-banner-text">
                  <div class="winner-banner-title">${escapeHtml(headline)}</div>
                  <div class="muted-note">
                    ${escapeHtml(msg.playerNames[state.winner])} · ${escapeHtml(msg.playAgainHint)}
                  </div>
                </div>
                <button type="button" class="ink-btn ink-btn-primary" data-action="create-room">
                  ${escapeHtml(msg.createRoom)}
                </button>
              </div>
            `;
          })()
        : '';

    const errorHtml = errorBannerText
      ? `<div class="error-toast" role="alert">
          <span>${escapeHtml(errorBannerText)}</span>
          <button type="button" class="ink-btn ink-btn-sm" data-action="dismiss-error">✕</button>
        </div>`
      : '';

    const battlefieldSvgHtml = renderBattlefieldSvg(state, {
      wobble,
      selectedSlot: isMyActionTurn && castleComplete ? selectedSlot : null,
      selectedPlayer: isMyActionTurn && castleComplete ? localRole : null,
      showSlotGuides: isMyActionTurn && castleComplete,
    });

    const shapeChoicesHtml = OBJECT_TYPES.map((objType) => {
      const active = selectedShape === objType;
      const previewColor = localRole === 'P1' ? P1_COLOR : P2_COLOR;
      const previewSvg = renderObjectSvg(objType, {
        variantOrLevel: 1,
        seed: previewSeed + OBJECT_TYPES.indexOf(objType) * 19,
        color: previewColor,
        wobble,
        width: 44,
        height: 38,
      });
      return `
        <button
          type="button"
          class="shape-choice${active ? ' shape-choice--active' : ''}"
          data-action="select-shape"
          data-shape="${objType}"
        >
          <span class="shape-choice-preview">${previewSvg}</span>
          <span class="shape-choice-meta">
            <span class="shape-choice-name">${escapeHtml(msg.objects[objType].name)}</span>
            <span class="shape-choice-desc">${escapeHtml(msg.objects[objType].shortDesc)}</span>
          </span>
        </button>
      `;
    }).join('');

    const slotChipsHtml = Array.from({ length: MAX_OBJECTS_PER_PLAYER }, (_, slotIdx) => {
      const isOpen = openSlots.includes(slotIdx);
      const isSel = isOpen && selectedSlot === slotIdx;
      return `
        <button
          type="button"
          class="slot-chip${isSel ? ' slot-chip--selected' : ''}"
          data-action="select-slot"
          data-slot="${slotIdx}"
          ${isOpen ? '' : 'disabled'}
        >#${slotIdx + 1}</button>
      `;
    }).join('');

    const upgradeOptionsHtml = upgradeableObjs
      .map(
        (obj) =>
          `<option value="${escapeHtml(obj.id)}"${obj.id === selectedUpgradeId ? ' selected' : ''}>${escapeHtml(
            `${msg.objects[obj.type].name} #${obj.slot + 1} (${msg.levelLabel.replace('{level}', String(obj.level))})`,
          )}</option>`,
      )
      .join('');

    const attackerOptionsHtml = offensiveObjs
      .map(
        (obj) =>
          `<option value="${escapeHtml(obj.id)}"${obj.id === selectedAttackerId ? ' selected' : ''}>${escapeHtml(
            `${msg.objects[obj.type].name} #${obj.slot + 1} (${msg.levelLabel.replace('{level}', String(obj.level))})`,
          )}</option>`,
      )
      .join('');

    const targetOptionsHtml =
      opponentDefenses.length > 0
        ? opponentDefenses
            .map(
              (obj) =>
                `<option value="${escapeHtml(obj.id)}"${obj.id === selectedTargetId ? ' selected' : ''}>${escapeHtml(
                  `${msg.objects[obj.type].name} #${obj.slot + 1} (${msg.hpLabel
                    .replace('{hp}', String(obj.hp ?? 0))
                    .replace('{maxHp}', String(obj.maxHp ?? 0))})`,
                )}</option>`,
            )
            .join('')
        : `<option value="castle" selected>${escapeHtml(msg.castleTargetLabel)}</option>`;

    const historyItemsHtml =
      state.history.length === 0
        ? `<li class="muted-note">${escapeHtml(msg.emptyLog)}</li>`
        : [...state.history]
            .reverse()
            .map(
              (ev) => `
              <li class="history-log-item">
                <span class="history-round-tag">R${ev.round}</span>
                <span>${escapeHtml(formatHistoryEvent(locale, ev))}</span>
              </li>`,
            )
            .join('');

    let rpsPromptText = msg.rpsPickPrompt;
    if (!activeRoom) {
      rpsPromptText = msg.waitingPeer;
    } else if (state.phase === 'rps_commit') {
      if (state.commits[localRole] !== null) {
        rpsPromptText = msg.rpsCommittedWaiting;
      } else if (state.commits[opponentRole] !== null) {
        rpsPromptText = `${msg.rpsOpponentCommitted} ${msg.rpsPickPrompt}`;
      }
    } else if (state.phase === 'rps_reveal') {
      rpsPromptText = msg.rpsRevealingPrompt;
    }

    const roundText = msg.roundLabel.replace('{round}', String(state.round));
    const actionCountText = msg.actionCountLabel.replace('{count}', String(state.actionCount));

    root.innerHTML = `
      <div class="desk-shell">
        <header class="masthead">
          <div class="brand-lockup">
            <div class="brand-logo">${renderLogoSvg()}</div>
            <div class="brand-text">
              <h1 class="brand-title">${escapeHtml(msg.appTitle)}</h1>
              <p class="brand-subtitle">${escapeHtml(msg.appSubtitle)}</p>
            </div>
          </div>

          <div class="header-controls">
            <label class="paper-control-pill">
              <span>${escapeHtml(msg.languageLabel)}</span>
              <select class="paper-select" data-testid="locale-select" aria-label="${escapeHtml(msg.languageLabel)}">
                ${localeOptions}
              </select>
            </label>
            <button type="button" class="ink-btn ink-btn-primary" data-testid="create-room-btn" data-action="create-room">
              ${escapeHtml(msg.createRoom)}
            </button>
          </div>
        </header>

        ${errorHtml}
        ${winnerBannerHtml}

        <div class="match-status-bar">
          <div class="status-group">
            <span class="stamp-badge stamp-badge--neutral" data-testid="round-badge">${escapeHtml(roundText)}</span>
            <span class="stamp-badge stamp-badge--neutral" data-testid="phase-badge">${escapeHtml(msg.phaseLabels[state.phase])}</span>
            <span class="muted-note">${escapeHtml(actionCountText)}</span>
          </div>
          <div class="status-group">
            ${
              session
                ? `<span class="stamp-badge stamp-badge--${localRole === 'P1' ? 'p1' : 'p2'}" data-testid="local-role-badge">${escapeHtml(msg.playerNames[localRole])}</span>
                   <span class="stamp-badge stamp-badge--neutral" data-testid="room-id-badge">${escapeHtml(msg.roomIdLabel)}: ${escapeHtml(session.roomId)}</span>
                   <span class="stamp-badge ${session.syncReconciling ? 'stamp-badge--warn' : 'stamp-badge--ok'}" data-testid="sync-status">
                     ${escapeHtml(session.syncReconciling ? msg.syncReconcilingLabel : msg.syncOkLabel)} (${escapeHtml(session.stateHash.slice(0, 8))})
                   </span>`
                : ''
            }
            <span class="stamp-badge ${transportBadgeTone}" data-testid="transport-status">
              ${escapeHtml(msg.networkStatuses[transportStatus])}
            </span>
          </div>
        </div>

        <div class="workspace-grid">
          <div class="board-column">
            <section class="paper-sheet paper-sheet--taped board-frame">
              <div class="battlefield-svg-wrap" id="battlefield-svg-container" data-testid="battlefield-svg">
                ${battlefieldSvgHtml}
              </div>

              <div class="board-toolbar">
                <label style="display:inline-flex;align-items:center;gap:8px;">
                  <span>${escapeHtml(msg.wobbleLabel)}</span>
                  <input id="wobble-slider" type="range" min="0" max="25" value="${wobbleValue}" aria-label="${escapeHtml(msg.wobbleLabel)}" />
                  <span class="mono-code" id="wobble-value">${wobble.toFixed(1)}</span>
                </label>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span class="muted-note">${escapeHtml(msg.rulesSummary)}</span>
                  <button type="button" class="ink-btn ink-btn-sm" data-action="redraw-seed">
                    ↻ ${escapeHtml(msg.redrawSeed)}
                  </button>
                </div>
              </div>
            </section>

            <div class="player-summary-row">
              ${renderPlayerSummaryCard('P1', state, localRole)}
              ${renderPlayerSummaryCard('P2', state, localRole)}
            </div>

            <section class="notebook-card">
              <h2 class="card-heading">
                <span>${escapeHtml(msg.battleLogHeading)}</span>
                <span class="mono-code">${state.history.length}</span>
              </h2>
              <ul class="history-log" data-testid="history-log">
                ${historyItemsHtml}
              </ul>
            </section>
          </div>

          <aside class="sidebar-column">
            <section class="notebook-card notebook-card--plain">
              <h2 class="card-heading">
                <span>${escapeHtml(msg.roomHeading)}</span>
                ${
                  session
                    ? `<button type="button" class="ink-btn ink-btn-sm" data-testid="switch-mqtt-btn" data-action="switch-mqtt" ${
                        transportStatus === 'connected_mqtt' || transportStatus === 'falling_back_mqtt' ? 'disabled' : ''
                      }>${escapeHtml(msg.switchToMqtt)}</button>`
                    : ''
                }
              </h2>

              ${
                session
                  ? `
                    <div class="invite-grid">
                      <div style="display:flex;flex-direction:column;gap:8px;min-width:0">
                        <div class="form-row">
                          <input
                            type="text"
                            class="paper-input mono-code"
                            readonly
                            value="${escapeHtml(session.inviteUrl)}"
                            data-testid="invite-url-input"
                            aria-label="${escapeHtml(msg.copyInvite)}"
                          />
                          <button type="button" class="ink-btn ink-btn-sm" data-testid="copy-invite-btn" data-action="copy-invite">
                            ${escapeHtml(inviteCopied ? msg.copiedInvite : msg.copyInvite)}
                          </button>
                        </div>
                        <p class="muted-note">${escapeHtml(msg.inviteQrHint)}</p>
                      </div>
                      <div class="qr-frame" data-testid="invite-qr" aria-label="Room Invite QR">
                        ${session.qrSvg}
                      </div>
                    </div>
                  `
                  : `<p class="muted-note" style="margin-bottom:10px">${escapeHtml(msg.inviteQrHint)}</p>`
              }

              <div class="form-row" style="margin-top:10px">
                <input
                  type="text"
                  class="paper-input mono-code"
                  placeholder="#room=...&k=..."
                  value="${escapeHtml(joinInputDraft)}"
                  data-testid="join-url-input"
                  aria-label="${escapeHtml(msg.joinRoom)}"
                />
                <button type="button" class="ink-btn ink-btn-sm" data-testid="join-room-btn" data-action="join-room">
                  ${escapeHtml(msg.joinRoom)}
                </button>
              </div>

              <details class="advanced-margin-details">
                <summary>${escapeHtml(msg.networkHeading)} (WebRTC / MQTT)</summary>
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
                  <label style="display:flex;flex-direction:column;gap:3px">
                    <span>WebRTC Timeout (ms)</span>
                    <input type="number" min="50" step="100" class="paper-input mono-code" data-field="webrtc-timeout" value="${escapeHtml(webrtcTimeoutDraft)}" />
                  </label>
                  <label style="display:flex;flex-direction:column;gap:3px">
                    <span>MQTT WSS Brokers</span>
                    <input type="text" class="paper-input mono-code" data-field="mqtt-brokers" value="${escapeHtml(mqttBrokersDraft)}" />
                  </label>
                </div>
              </details>
            </section>

            <section class="notebook-card notebook-card--plain">
              <h2 class="card-heading">
                <span>${escapeHtml(msg.rpsHeading)}</span>
                ${
                  activeRoom && state.phase === 'rps_commit'
                    ? `<span class="mono-code">${state.commits[localRole] ? '✓' : '…'} / ${state.commits[opponentRole] ? '✓' : '…'}</span>`
                    : ''
                }
              </h2>
              <p class="muted-note">${escapeHtml(rpsPromptText)}</p>
              <div class="rps-buttons">
                <button type="button" class="ink-btn rps-btn" data-testid="rps-rock" data-action="rps-move" data-move="rock" ${canCommitRps ? '' : 'disabled'}>
                  <span class="rps-glyph">✊</span>
                  <span>${escapeHtml(msg.rpsMoves.rock)}</span>
                </button>
                <button type="button" class="ink-btn rps-btn" data-testid="rps-paper" data-action="rps-move" data-move="paper" ${canCommitRps ? '' : 'disabled'}>
                  <span class="rps-glyph">✋</span>
                  <span>${escapeHtml(msg.rpsMoves.paper)}</span>
                </button>
                <button type="button" class="ink-btn rps-btn" data-testid="rps-scissors" data-action="rps-move" data-move="scissors" ${canCommitRps ? '' : 'disabled'}>
                  <span class="rps-glyph">✌️</span>
                  <span>${escapeHtml(msg.rpsMoves.scissors)}</span>
                </button>
              </div>
              ${
                showManualRevealFallback
                  ? `<div style="margin-top:10px">
                      <button type="button" class="ink-btn ink-btn-sm ink-btn-primary" data-action="manual-reveal">
                        ${escapeHtml(msg.rpsRevealingPrompt)}
                      </button>
                    </div>`
                  : ''
              }
            </section>

            <section class="notebook-card notebook-card--plain">
              <h2 class="card-heading">
                <span>${escapeHtml(msg.actionHeading)}</span>
              </h2>
              <p class="muted-note" style="margin-bottom:10px">
                ${
                  state.phase === 'action'
                    ? escapeHtml(isMyActionTurn ? msg.yourTurnPrompt : msg.opponentTurnPrompt)
                    : escapeHtml(castleComplete ? msg.castleCompleteHint : msg.castleRuleHint)
                }
              </p>

              <div class="action-section">
                <div class="action-block${isMyActionTurn && !castleComplete ? ' action-block--highlighted' : castleComplete ? ' action-block--muted' : ''}">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                    <span class="muted-note">
                      ${escapeHtml(castleComplete ? msg.castleCompleteHint : msg.castleRuleHint)}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="ink-btn ink-btn-blue"
                    data-testid="build-castle-btn"
                    data-action="build-castle"
                    ${isMyActionTurn && !castleComplete ? '' : 'disabled'}
                  >
                    ${escapeHtml(msg.buildCastleBtn)}
                  </button>
                </div>

                <div class="action-block${isMyActionTurn && castleComplete ? ' action-block--highlighted' : !castleComplete ? ' action-block--muted' : ''}">
                  <div class="shape-picker-grid">${shapeChoicesHtml}</div>
                  <div>
                    <div class="muted-note" style="margin-bottom:4px">${escapeHtml(msg.slotLabel.replace('#{slot}', ''))}</div>
                    <div class="slot-chips">${slotChipsHtml}</div>
                  </div>
                  <button
                    type="button"
                    class="ink-btn"
                    data-testid="place-object-btn"
                    data-action="place-object"
                    ${isMyActionTurn && castleComplete && openSlots.length > 0 ? '' : 'disabled'}
                  >
                    ${escapeHtml(msg.placeObjectBtn)}
                  </button>
                </div>

                <div class="action-block${!castleComplete ? ' action-block--muted' : ''}">
                  <div class="form-row">
                    <select
                      class="paper-select"
                      data-field="upgrade-select"
                      aria-label="${escapeHtml(msg.upgradeObjectBtn)}"
                      ${isMyActionTurn && castleComplete && upgradeableObjs.length > 0 ? '' : 'disabled'}
                    >
                      ${upgradeOptionsHtml || `<option value="">—</option>`}
                    </select>
                    <button
                      type="button"
                      class="ink-btn"
                      data-testid="upgrade-object-btn"
                      data-action="upgrade-object"
                      ${isMyActionTurn && castleComplete && upgradeableObjs.length > 0 ? '' : 'disabled'}
                    >
                      ${escapeHtml(msg.upgradeObjectBtn)}
                    </button>
                  </div>
                </div>

                <div class="action-block${!castleComplete ? ' action-block--muted' : ''}">
                  <div class="form-row">
                    <select
                      class="paper-select"
                      data-field="attacker-select"
                      aria-label="${escapeHtml(msg.attackBtn)}"
                      ${isMyActionTurn && castleComplete && offensiveObjs.length > 0 ? '' : 'disabled'}
                    >
                      ${attackerOptionsHtml || `<option value="">—</option>`}
                    </select>
                    <select
                      class="paper-select"
                      data-field="target-select"
                      aria-label="${escapeHtml(msg.targetLabel)}"
                      ${isMyActionTurn && castleComplete && offensiveObjs.length > 0 ? '' : 'disabled'}
                    >
                      ${targetOptionsHtml}
                    </select>
                    <button
                      type="button"
                      class="ink-btn ink-btn-red"
                      data-testid="attack-btn"
                      data-action="attack"
                      ${isMyActionTurn && castleComplete && offensiveObjs.length > 0 ? '' : 'disabled'}
                    >
                      ${escapeHtml(msg.attackBtn)}
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>
    `;
  }

  function onRootClick(event: Event): void {
    const target = event.target as HTMLElement | null;
    const actionEl = target?.closest<HTMLElement>('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    if (!action) return;

    if (action === 'create-room') {
      void handleCreateRoom();
      return;
    }
    if (action === 'join-room') {
      void handleJoinRoom();
      return;
    }
    if (action === 'copy-invite') {
      void handleCopyInvite();
      return;
    }
    if (action === 'switch-mqtt') {
      if (session) {
        void session.network.switchToMqtt();
      }
      return;
    }
    if (action === 'dismiss-error') {
      clearError();
      render();
      return;
    }
    if (action === 'redraw-seed') {
      previewSeed += 1;
      render();
      return;
    }
    if (action === 'rps-move') {
      const move = actionEl.dataset.move;
      if (move === 'rock' || move === 'paper' || move === 'scissors') {
        void handleRpsPick(move);
      }
      return;
    }
    if (action === 'manual-reveal') {
      if (session) {
        void maybeAutoReveal(session);
      }
      return;
    }
    if (action === 'build-castle') {
      void handleBuildCastle();
      return;
    }
    if (action === 'select-shape') {
      const shape = actionEl.dataset.shape;
      if (shape === 'wall' || shape === 'shield' || shape === 'gun' || shape === 'bomb') {
        selectedShape = shape;
        render();
      }
      return;
    }
    if (action === 'select-slot') {
      const slotNum = Number(actionEl.dataset.slot);
      if (Number.isInteger(slotNum) && slotNum >= 0 && slotNum < MAX_OBJECTS_PER_PLAYER) {
        selectedSlot = slotNum;
        render();
      }
      return;
    }
    if (action === 'place-object') {
      void handlePlaceObject();
      return;
    }
    if (action === 'upgrade-object') {
      void handleUpgradeObject();
      return;
    }
    if (action === 'attack') {
      void handleAttack();
    }
  }

  function onRootChange(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    if (target.matches('[data-testid="locale-select"]')) {
      const val = (target as HTMLSelectElement).value;
      if (isLocale(val) && val !== locale) {
        locale = val;
        saveStoredLocale(locale);
        render();
      } else if (!isLocale(val)) {
        locale = DEFAULT_LOCALE;
        saveStoredLocale(locale);
        render();
      }
      return;
    }

    if (target.matches('[data-field="upgrade-select"]')) {
      selectedUpgradeId = (target as HTMLSelectElement).value;
      return;
    }
    if (target.matches('[data-field="attacker-select"]')) {
      selectedAttackerId = (target as HTMLSelectElement).value;
      return;
    }
    if (target.matches('[data-field="target-select"]')) {
      selectedTargetId = (target as HTMLSelectElement).value;
      return;
    }
  }

  function onRootInput(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    if (target.id === 'wobble-slider') {
      const raw = Number((target as HTMLInputElement).value);
      wobbleValue = Number.isFinite(raw) ? Math.max(0, Math.min(25, raw)) : 10;
      const wobble = wobbleValue / 10;
      const labelEl = root.querySelector('#wobble-value');
      if (labelEl) {
        labelEl.textContent = wobble.toFixed(1);
      }
      const boardContainer = root.querySelector('#battlefield-svg-container');
      if (boardContainer) {
        const state = getCurrentState();
        const role = getLocalRole();
        const isMyActionTurn =
          session !== null &&
          state.status === 'playing' &&
          state.phase === 'action' &&
          state.pendingActionPlayer === role;
        const castleComplete = state.players[role].castle.charsBuilt >= 4;
        boardContainer.innerHTML = renderBattlefieldSvg(state, {
          wobble,
          selectedSlot: isMyActionTurn && castleComplete ? selectedSlot : null,
          selectedPlayer: isMyActionTurn && castleComplete ? role : null,
          showSlotGuides: isMyActionTurn && castleComplete,
        });
      }
      return;
    }

    if (target.matches('[data-testid="join-url-input"]')) {
      joinInputDraft = (target as HTMLInputElement).value;
      return;
    }
    if (target.matches('[data-field="webrtc-timeout"]')) {
      webrtcTimeoutDraft = (target as HTMLInputElement).value;
      return;
    }
    if (target.matches('[data-field="mqtt-brokers"]')) {
      mqttBrokersDraft = (target as HTMLInputElement).value;
    }
  }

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
