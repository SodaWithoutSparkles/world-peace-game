import {
  generateNonce,
  computeCommitHash,
} from '../game/crypto.ts';
import type {
  PlayerAction,
  PlayerId,
  RpsMove,
} from '../game/types.ts';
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
} from '../net/invite.ts';
import { githubIcon, icon } from './art.ts';
import {
  buildDiagnostics,
  getPanelTitle,
  renderInvitation,
  renderPanelContent,
  type Panel,
  type PanelRenderContext,
} from './panels.ts';
import { createRoomSession, type RoomSession } from './session.ts';
import {
  classifyErrorCode,
  loadPendingRps,
  loadStoredRole,
  parseNetworkOverridesFromQuery,
  savePendingRps,
  saveStoredStarted,
  type PendingRpsSecret,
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
import { button, countdownTag, escapeHtml, renderConnecting, renderHome, renderMatch, shapes, type Selection } from './views.ts';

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
      session,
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
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound);
      if (changed) render();
      else updateCountdownElements(sheet, session, now);
    }, 500);
  }

  async function handleRpsForfeit(currentSession: RoomSession, round: number): Promise<void> {
    const state = currentSession.sync.getState();
    const role = currentSession.sync.getLocalRole();
    const other: PlayerId = role === 'P1' ? 'P2' : 'P1';
    if (
      disposed ||
      session !== currentSession ||
      isSessionOffline(currentSession) ||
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

    const activeSession = await createRoomSession({
      roomId,
      roomSecret,
      forcedRole,
      freshHost,
      webrtcTimeoutDraft,
      mqttBrokersDraft,
      mqttConnectTimeoutMs,
      tipCount: getHelp(locale).rules.length,
      isActive: (candidate) => !disposed && session === candidate,
      onRender: render,
      onAutoReveal: (candidate) => void maybeAutoReveal(candidate),
      onResetSelection: () => {
        selection = { mode: 'idle' };
      },
      onMatchReset: () => {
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
    });

    if (disposed) return;
    session = activeSession;
    joinInputDraft = '';
    ensureTickTimer();
    render();
    void activeSession.network.connect();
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
    if (current === 'rules' || current === 'help') {
      const active = dialog.querySelector<HTMLButtonElement>('.current');
      active?.setAttribute('aria-pressed', 'true');
      active?.focus({ preventScroll: true });
    }
  }

  function refreshDebug(): void {
    const output = dialog.querySelector('pre');
    if (output) output.textContent = buildDiagnostics(panelCtx());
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
      const { forfeitRound } = syncSessionTimers(session, getHelp(locale).rules.length, now);
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound);
      if (session.freshHost && !session.rejoining) {
        const statusLine = session.transportStatus === 'error'
          ? button('retry', ui.retry)
          : session.connectWaitingPeer
            ? `<p class="waiting-text" role="status">${ui.waiting}</p>`
            : `<p class="waiting-text" role="status">${ui.waiting}</p><p class="connect-meta">${ui.connectingVia.replace('{method}', session.connectMethod ?? 'WebRTC')}${countdownTag('connect', remainingSec(session.connectDeadlineMs, now))}</p>`;
        content = `<nav>${button('home', ui.back, 'back', 'icon-btn')}${menu}</nav>
          <section class="waiting"><h2>${ui.inviteFriend}</h2>
          ${renderInvitation(panelCtx())}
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
      const { forfeitRound } = syncSessionTimers(session, getHelp(locale).rules.length, now);
      if (forfeitRound !== null) void handleRpsForfeit(session, forfeitRound);
      const state = session.sync.getState();
      const role = session.sync.getLocalRole();
      content = renderMatch({
        state, role, locale, selection, wobble: wobbleValue / 10, portrait: portrait.matches,
        committing: session.commitInFlight,
        rematch: session.sync.getRematchStatus(),
        canRetryReveal: !!session.pendingRps && !session.revealInFlight && !!errorBannerText,
        offline: isSessionOffline(session),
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
