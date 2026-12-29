import { BOT_DIFFICULTIES, type BotDifficulty } from '../bot/bot.ts';
import type { PlayerAction, PlayerId } from '../game/types.ts';
import { getHelp } from '../i18n/help.ts';
import {
  getMessages,
  getUiCopy,
  isLocale,
  loadStoredLocale,
  saveStoredLocale,
  type Locale,
  type RuleErrorCode,
} from '../i18n/messages.ts';
import {
  generateRoomId,
  generateRoomSecret,
  parseInviteParams,
  stripJoinPath,
} from '../net/invite.ts';
import { DEFAULT_MQTT_BROKERS } from '../net/types.ts';
import { attackFxDurationMs, type AttackFx } from '../svg/attackFx.ts';
import { githubIcon, icon } from './art.ts';
import { createBotMatch, type BotMatch } from './botMatch.ts';
import { copyTextWithFallback } from './clipboard.ts';
import { LobbyController } from './lobbyActions.ts';
import {
  buildDiagnostics,
  getPanelTitle,
  renderPanelContent,
  renderPublicBoard,
  type Panel,
  type PanelRenderContext,
} from './panels.ts';
import { handleRpsForfeit, handleRpsPick, maybeAutoReveal, type RpsActionDeps } from './rpsActions.ts';
import { createRoomSession, type CreateRoomSessionOptions, type RoomSession } from './session.ts';
import {
  classifyErrorCode,
  loadStoredRole,
  parseNetworkOverridesFromQuery,
  resolveConfiguredNetworkSettings,
  saveStoredStarted,
} from './storage.ts';
import {
  DISCONNECT_TIMEOUT_MS,
  TIP_ROTATE_MS,
  isSessionOffline,
  nextRandomTip,
  remainingSec,
  syncSessionTimers,
  updateCountdownElements,
} from './timers.ts';
import {
  button,
  escapeHtml,
  renderConnecting,
  renderHome,
  renderMatch,
  shapes,
  type Selection,
} from './views.ts';
import { renderWaitingHost } from './waitingView.ts';

export function mountApp(root: HTMLElement): () => void {
  const initialQuery = parseNetworkOverridesFromQuery();

  let locale: Locale = loadStoredLocale();
  let wobbleValue = 10; // 0..25 slider -> wobble = wobbleValue / 10
  let joinInputDraft = '';
  let webrtcTimeoutDraft = String(initialQuery.webrtcTimeoutMs);
  let mqttBrokersDraft = initialQuery.mqttBrokersExplicit ? initialQuery.mqttBrokers.join(', ') : '';
  const mqttConnectTimeoutMs = initialQuery.mqttConnectTimeoutMs;

  let selection: Selection = { mode: 'idle' };
  let panel: Panel | null = null;
  let loading = false;
  let submitting = false;
  let lastError = '';
  let errorCode: RuleErrorCode | null = null;
  let inviteCopied = false;
  let copiedResetTimer: ReturnType<typeof setTimeout> | null = null;
  let attackFx: AttackFx | null = null;
  let attackFxTimer: ReturnType<typeof setTimeout> | null = null;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let session: RoomSession | null = null;
  let botMatch: BotMatch | null = null;
  let botDifficulty: BotDifficulty | null = null;
  let disposed = false;

  const portrait = window.matchMedia('(max-aspect-ratio: 1/1)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  root.innerHTML = '<main class="sheet"></main><dialog aria-labelledby="panel-title"></dialog>';
  const sheet = root.querySelector('main')!;
  const dialog = root.querySelector('dialog')!;

  const lobby = new LobbyController({
    getSession: () => session,
    getLocale: () => locale,
    getNetworkDrafts: () => ({ webrtcTimeoutDraft, mqttBrokersDraft, mqttConnectTimeoutMs }),
    isDisposed: () => disposed,
    isPublicPanelOpen: () => panel === 'public',
    onRender: render,
    onPublicBoardChange: () => {
      if (panel !== 'public' || !dialog.open) return;
      const body = dialog.querySelector('.panel-body');
      if (body) body.innerHTML = renderPublicBoard(panelCtx());
    },
  });

  const rpsDeps: RpsActionDeps = {
    isActive: (candidate) => !disposed && session === candidate,
    onRender: render,
    onError: setError,
    onClearError: clearError,
  };

  function panelCtx(): PanelRenderContext {
    return {
      locale,
      wobbleValue,
      joinInputDraft,
      webrtcTimeoutDraft,
      mqttBrokersDraft,
      selection,
      lastError,
      inviteCopied,
      publicStatus: lobby.status,
      publicEntries: lobby.entries,
      session,
      isBot: botDifficulty !== null,
    };
  }

  function setError(code: RuleErrorCode): void {
    lastError = code;
    errorCode = code;
    render();
  }

  function clearError(): void {
    errorCode = null;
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
      const { changed, forfeitRound } = syncSessionTimers(session, getHelp(locale).rules.length, now);
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound, rpsDeps);
      if (changed) render();
      else updateCountdownElements(sheet, session, now);
    }, 500);
  }

  function clearAttackFx(): void {
    if (attackFxTimer !== null) {
      clearTimeout(attackFxTimer);
      attackFxTimer = null;
    }
    attackFx = null;
    sheet.querySelector('.fx-layer')?.remove();
  }

  function showAttackFx(fx: AttackFx): void {
    clearAttackFx();
    attackFx = fx;
    attackFxTimer = setTimeout(() => {
      attackFxTimer = null;
      if (attackFx === fx) {
        attackFx = null;
        sheet.querySelector('.fx-layer')?.remove();
      }
    }, attackFxDurationMs(fx) + 80);
  }

  async function teardownSession(): Promise<void> {
    clearAttackFx();
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (botMatch) {
      botMatch.stop();
      botMatch = null;
      botDifficulty = null;
    }
    if (!session) return;
    const prev = session;
    session = null;
    lobby.unpublishBackground(prev);
    await prev.network.disconnect();
  }

  async function enterRoom(
    roomId: string,
    roomSecret: string,
    forcedRole?: PlayerId,
    freshHost = false,
    isPublic = false,
    autoPublish = false,
  ): Promise<void> {
    if (loading) return;
    loading = true;
    clearError();
    lastError = '';
    inviteCopied = false;
    selection = { mode: 'idle' };
    closePanel();
    try {
      await startRoom(roomId, roomSecret, forcedRole, freshHost, isPublic);
      if (autoPublish && session && session.roomId === roomId) {
        void lobby.publishCurrentRoom();
      }
    } catch (error) {
      setError(classifyErrorCode(error));
    } finally {
      loading = false;
      render();
    }
  }

  function sessionCreateOptions(
    roomId: string,
    roomSecret: string,
    options: {
      forcedRole?: PlayerId;
      freshHost?: boolean;
      isPublic?: boolean;
      transportFactories?: CreateRoomSessionOptions['transportFactories'];
    } = {},
  ): CreateRoomSessionOptions {
    return {
      roomId,
      roomSecret,
      forcedRole: options.forcedRole,
      freshHost: options.freshHost ?? false,
      isPublic: options.isPublic ?? false,
      transportFactories: options.transportFactories,
      webrtcTimeoutDraft,
      mqttBrokersDraft,
      mqttConnectTimeoutMs,
      tipCount: getHelp(locale).rules.length,
      isActive: (candidate) => !disposed && session === candidate,
      onRender: render,
      onAutoReveal: (candidate) => void maybeAutoReveal(candidate, rpsDeps),
      onResetSelection: () => {
        selection = { mode: 'idle' };
      },
      onAttackFx: showAttackFx,
      onMatchReset: () => {
        clearAttackFx();
        if (panel === 'history') closePanel();
      },
      onPeerJoinedRoom: () => {
        if (panel === 'invite' || panel === 'join') closePanel();
      },
      onError: setError,
      onClearError: clearError,
      onLastError: (message) => {
        lastError = message;
      },
    };
  }

  async function startRoom(
    roomId: string,
    roomSecret: string,
    forcedRole?: PlayerId,
    freshHost = false,
    isPublic = false,
  ): Promise<void> {
    clearError();
    const previous = teardownSession();
    render();
    await previous;

    const activeSession = await createRoomSession(sessionCreateOptions(roomId, roomSecret, {
      forcedRole,
      freshHost,
      isPublic,
    }));

    if (disposed) return;
    session = activeSession;
    joinInputDraft = '';
    ensureTickTimer();
    render();
    void activeSession.network.connect();
  }

  async function startBotMatch(difficulty: BotDifficulty): Promise<void> {
    if (loading) return;
    loading = true;
    clearError();
    lastError = '';
    inviteCopied = false;
    selection = { mode: 'idle' };
    closePanel();
    let match: BotMatch | null = null;
    let activeSession: RoomSession | null = null;
    let createdRoom = false;
    try {
      const previous = teardownSession();
      render();
      await previous;
      const roomId = generateRoomId();
      const roomSecret = generateRoomSecret();
      match = await createBotMatch(roomId, { difficulty });
      if (disposed) {
        match.stop();
        match = null;
        return;
      }
      createdRoom = true;
      activeSession = await createRoomSession(sessionCreateOptions(roomId, roomSecret, {
        forcedRole: 'P1',
        freshHost: true,
        isPublic: false,
        transportFactories: match.transportFactories,
      }));
      if (disposed) {
        match.stop();
        match = null;
        return;
      }
      session = activeSession;
      botMatch = match;
      botDifficulty = difficulty;
      joinInputDraft = '';
      ensureTickTimer();
      render();
      await match.start(activeSession);
      if (typeof window !== 'undefined' && session === activeSession) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch (error) {
      if (match && botMatch === match) {
        await teardownSession();
      } else if (match) {
        match.stop();
        match = null;
        if (activeSession && session === activeSession) await teardownSession();
      } else if (activeSession && session === activeSession) {
        await teardownSession();
      }
      if (createdRoom && session === null && typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      setError(classifyErrorCode(error));
    } finally {
      loading = false;
      render();
    }
  }

  async function handleCreateRoom(autoPublish = false): Promise<void> {
    await enterRoom(generateRoomId(), generateRoomSecret(), 'P1', true, autoPublish, autoPublish);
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
    const inputEl = root.querySelector<HTMLInputElement>('[data-testid="invite-url-input"]');
    const copied = await copyTextWithFallback(session.inviteUrl, inputEl);
    inviteCopied = copied;
    updateCopyLabel();
    if (copied) {
      if (copiedResetTimer !== null) clearTimeout(copiedResetTimer);
      copiedResetTimer = setTimeout(() => {
        inviteCopied = false;
        copiedResetTimer = null;
        if (!disposed) updateCopyLabel();
      }, 2000);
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

  function openPanel(current: Panel): void {
    const ui = getUiCopy(locale);
    panel = current;
    dialog.innerHTML = `<header>
      ${current === 'debug' ? button('menu', ui.back, 'back', 'icon-btn') : ''}
      <h2 id="panel-title">${getPanelTitle(locale, current)}</h2>${button('close', ui.close, 'close', 'icon-btn')}
    </header><div class="panel-body">${renderPanelContent(current, panelCtx())}</div>`;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    if (current === 'join') dialog.querySelector('input')?.focus();
    if (current === 'debug') refreshDebug();
    if (current === 'public') lobby.startBrowser();
    if (current === 'rules' || current === 'help') {
      const active = dialog.querySelector<HTMLButtonElement>('.current');
      active?.setAttribute('aria-pressed', 'true');
      active?.focus({ preventScroll: true });
    }
  }

  function refreshDebug(): void {
    const output = dialog.querySelector('pre');
    if (output) output.textContent = buildDiagnostics(panelCtx());
    if (botDifficulty !== null) return;
    const mqtt = dialog.querySelector<HTMLButtonElement>('[data-action="switch-mqtt"]');
    if (mqtt) mqtt.disabled = session?.transportStatus === 'connected_mqtt' || session?.transportStatus === 'falling_back_mqtt';
  }

  function closePanel(): void {
    if (panel === 'join') clearError();
    if (panel === 'public') lobby.stopBrowser();
    panel = null;
    dialog.close();
    dialog.replaceChildren();
  }

  function render(): void {
    if (disposed) return;
    const ui = getUiCopy(locale);
    document.documentElement.lang = locale;
    const errorBannerText = errorCode ? getMessages(locale).errors[errorCode] : '';
    const playing = session?.started ?? false;
    sheet.className = playing ? 'sheet match' : 'sheet lobby';
    const menu = button('menu', ui.menu, 'menu', 'icon-btn');
    let content: string;
    if (!session) {
      const github = `<a class="icon-btn" href="https://github.com/SodaWithoutSparkles/world-peace-game" target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub">${githubIcon()}</a>`;
      content = `<nav class="home-nav">${github}${menu}</nav>${renderHome(locale, loading)}`;
    } else if (!playing) {
      const now = Date.now();
      const { forfeitRound } = syncSessionTimers(session, getHelp(locale).rules.length, now);
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound, rpsDeps);
      content = session.freshHost && !session.rejoining
        ? renderWaitingHost(locale, session, panelCtx(), now, menu)
        : `<nav>${button('home', ui.back, 'back', 'icon-btn')}${menu}</nav>` + renderConnecting({
            locale,
            method: session.connectMethod,
            countdownSec: remainingSec(session.connectDeadlineMs, now),
            waitingPeer: session.connectWaitingPeer,
            failed: session.transportStatus === 'error',
            timedOut: session.connectTimedOut,
            tipIndex: session.tipIndex,
          });
    } else {
      const now = Date.now();
      const { forfeitRound } = syncSessionTimers(session, getHelp(locale).rules.length, now);
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound, rpsDeps);
      content = renderMatch({
        state: session.sync.getState(),
        role: session.sync.getLocalRole(),
        locale,
        selection,
        wobble: wobbleValue / 10,
        portrait: portrait.matches,
        committing: session.commitInFlight,
        rematch: session.sync.getRematchStatus(),
        canRetryReveal: !!session.pendingRps && session.revealInFlight !== session.pendingRps && !!errorBannerText,
        offline: isSessionOffline(session),
        offlineCountdown: remainingSec(session.offlineDeadlineMs, now),
        offlineTimedOut: session.offlineTimedOut,
        rpsCountdown: remainingSec(session.rpsDeadlineMs, now),
        attackFx,
        reducedMotion: reducedMotion.matches,
        botDifficulty,
      });
    }
    const alert = errorBannerText && panel !== 'join'
      ? `<div class="alert" role="alert">${escapeHtml(errorBannerText)}${button('dismiss-error', ui.close, 'close', 'icon-btn')}</div>`
      : '';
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
    const { action, shape, move, objectId, slot, roomId, difficulty } = el.dataset;
    switch (action) {
      case 'menu': case 'debug': case 'help': case 'rules': case 'history': case 'leave': case 'invite': case 'join': case 'public':
        return openPanel(action);
      case 'practice-bot': return openPanel('bot');
      case 'start-bot': {
        const picked = BOT_DIFFICULTIES.find((item) => item === difficulty);
        if (!picked) return;
        closePanel();
        return void startBotMatch(picked);
      }
      case 'close': return closePanel();
      case 'create-room': return void handleCreateRoom(false);
      case 'create-public-room': return void handleCreateRoom(true);
      case 'publish-room': return void lobby.publishCurrentRoom();
      case 'unpublish-room': return void lobby.unpublishCurrentRoom();
      case 'refresh-public-rooms': return lobby.startBrowser();
      case 'join-public-room': {
        const entry = lobby.findEntry(roomId);
        if (!entry) return;
        return void enterRoom(entry.roomId, entry.roomSecret, 'P2', false, true, false);
      }
      case 'rematch': return void handleRematch('request');
      case 'accept-rematch': return void handleRematch('accept');
      case 'decline-rematch': return void handleRematch('decline');
      case 'join-room': return void handleJoinRoom();
      case 'copy-invite': return void handleCopyInvite();
      case 'home':
        closePanel();
        clearError();
        if (session) saveStoredStarted(session.roomId, false);
        window.history.replaceState(null, '', stripJoinPath(window.location.pathname) + window.location.search);
        void teardownSession();
        render();
        return;
      case 'retry':
        clearError();
        if (session) {
          session.connectTimedOut = false;
          session.connectDeadlineMs = null;
          session.offlineTimedOut = false;
          session.offlineDeadlineMs = session.started ? Date.now() + DISCONNECT_TIMEOUT_MS : null;
          session.tipIndex = nextRandomTip(session.tipIndex, getHelp(locale).rules.length);
          session.tipNextAtMs = Date.now() + TIP_ROTATE_MS;
          void session.network.connect();
        }
        return render();
      case 'next-tip':
        if (session) {
          session.tipIndex = nextRandomTip(session.tipIndex, getHelp(locale).rules.length);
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
        if (session && (move === 'rock' || move === 'paper' || move === 'scissors')) {
          void handleRpsPick(session, move, rpsDeps);
        }
        return;
      case 'manual-reveal':
        if (session) void maybeAutoReveal(session, rpsDeps);
        return;
      case 'reset-selection':
        return select({ mode: selection.mode === 'place' ? 'picker' : selection.mode === 'target' ? 'attack' : 'idle' });
      case 'place-object': return select({ mode: 'picker' });
      case 'attack': return select({ mode: 'attack' });
      case 'upgrade-object': return select({ mode: 'upgrade' });
      case 'select-shape': {
        const choice = shapes.find((item) => item === shape);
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
    if (target instanceof HTMLInputElement && target.dataset.field === 'mqtt-broker-toggle') {
      const checked = [...dialog.querySelectorAll<HTMLInputElement>('[data-field="mqtt-broker-toggle"]:checked')]
        .map((el) => el.value);
      const defaults = new Set<string>(DEFAULT_MQTT_BROKERS);
      const custom = mqttBrokersDraft
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && !defaults.has(item));
      const next = [...checked, ...custom];
      if (next.length === 0) {
        target.checked = true;
        return;
      }
      mqttBrokersDraft = next.join(', ');
      const input = dialog.querySelector<HTMLInputElement>('[data-field="mqtt-brokers"]');
      if (input) input.value = mqttBrokersDraft;
      if (session) {
        const net = resolveConfiguredNetworkSettings(webrtcTimeoutDraft, mqttBrokersDraft);
        session.network.setMqttOptions(net.mqttBrokers, net.mqttConnectAll);
      }
      refreshDebug();
      return;
    }
    if (target instanceof HTMLSelectElement && isLocale(target.value)) {
      locale = target.value;
      saveStoredLocale(locale);
      session?.lobbyPublisher?.setLocale(locale);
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
      const active = new Set(mqttBrokersDraft.split(',').map((item) => item.trim()).filter(Boolean));
      for (const box of dialog.querySelectorAll<HTMLInputElement>('[data-field="mqtt-broker-toggle"]')) {
        box.checked = active.has(box.value);
      }
      if (session) {
        const net = resolveConfiguredNetworkSettings(webrtcTimeoutDraft, mqttBrokersDraft);
        session.network.setMqttOptions(net.mqttBrokers, net.mqttConnectAll);
      }
      refreshDebug();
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

  function onPageHide(): void {
    lobby.unpublishBackground(session);
  }

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleJoinRoom();
  });
  dialog.addEventListener('cancel', closePanel);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closePanel();
  });
  portrait.addEventListener('change', render);
  root.addEventListener('keydown', onKeyDown);
  root.addEventListener('click', onRootClick);
  root.addEventListener('change', onRootChange);
  root.addEventListener('input', onRootInput);
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('pagehide', onPageHide);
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
    lobby.stopBrowser();
    closePanel();
    portrait.removeEventListener('change', render);
    root.removeEventListener('keydown', onKeyDown);
    if (copiedResetTimer !== null) {
      clearTimeout(copiedResetTimer);
      copiedResetTimer = null;
    }
    clearAttackFx();
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('change', onRootChange);
    root.removeEventListener('input', onRootInput);
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('pagehide', onPageHide);
    }
    void teardownSession();
  };
}
