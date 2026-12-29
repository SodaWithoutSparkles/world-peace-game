import { BOT_DIFFICULTIES, type BotDifficulty } from '../bot/bot.ts';
import type { GameState, PlayerId } from '../game/types.ts';
import { getHelp } from '../i18n/help.ts';
import {
  SUPPORTED_LOCALES,
  formatHistoryEvent,
  getLocaleLabel,
  getMessages,
  getUiCopy,
  type Locale,
} from '../i18n/messages.ts';
import type { LobbyBrowserStatus } from '../net/lobbyClient.ts';
import type { LobbyEntry } from '../net/publicLobby.ts';
import type { RematchStatus } from '../net/sync.ts';
import {
  DEFAULT_MQTT_BROKERS,
  selectPinnedBrokerIndex,
  type TransportStatus,
} from '../net/types.ts';
import { renderObjectSvg } from '../svg/sprites.ts';
import { icon } from './art.ts';
import { button, escapeHtml, shapes, type Selection } from './views.ts';

export type Panel = 'menu' | 'history' | 'help' | 'rules' | 'debug' | 'leave' | 'invite' | 'join' | 'public' | 'bot';

const PANEL_TITLES: Record<Panel, (locale: Locale) => string> = {
  menu: (loc) => getUiCopy(loc).menu,
  debug: (loc) => getUiCopy(loc).debug,
  help: (loc) => getUiCopy(loc).help,
  rules: (loc) => getUiCopy(loc).help,
  history: (loc) => getMessages(loc).battleLogHeading,
  invite: (loc) => getUiCopy(loc).inviteFriend,
  leave: (loc) => getUiCopy(loc).leaveRoom,
  join: (loc) => getMessages(loc).joinRoom,
  public: (loc) => getUiCopy(loc).publicRooms,
  bot: (loc) => getUiCopy(loc).practiceBot,
};

export function getPanelTitle(locale: Locale, panel: Panel): string {
  return PANEL_TITLES[panel](locale);
}

export interface PanelSessionInfo {
  roomId: string;
  inviteUrl: string;
  qrSvg: string;
  started: boolean;
  transportStatus: TransportStatus;
  greetedPeers: ReadonlySet<string>;
  syncReconciling: boolean;
  stateHash: string;
  sync: {
    getState(): GameState;
    getLocalRole(): PlayerId;
    getRematchStatus(): RematchStatus;
  };
}

export interface PanelRenderContext {
  locale: Locale;
  wobbleValue: number;
  joinInputDraft: string;
  webrtcTimeoutDraft: string;
  mqttBrokersDraft: string;
  selection: Selection;
  lastError: string;
  inviteCopied: boolean;
  publicStatus: LobbyBrowserStatus;
  publicEntries: readonly LobbyEntry[];
  session: PanelSessionInfo | null;
  isBot?: boolean;
}

const LOCALE_BADGE: Record<Locale, string> = {
  'zh-hant': '繁',
  'zh-hans': '简',
  en: 'EN',
};

export function renderPublicBoard(ctx: PanelRenderContext, now = Date.now()): string {
  const ui = getUiCopy(ctx.locale);
  const statusLine = ctx.publicStatus === 'connecting'
    ? `<p class="public-status" role="status">${escapeHtml(ui.connecting)}</p>`
    : ctx.publicStatus === 'error'
      ? `<p class="public-status danger" role="alert">${escapeHtml(ui.publicRoomsError)}</p>`
      : ctx.publicEntries.length === 0
        ? `<p class="public-status" role="status">${escapeHtml(ui.publicRoomsEmpty)}</p>`
        : '';

  const rows = ctx.publicEntries.map((entry) => {
    const sec = Math.max(0, Math.floor((now - entry.createdAt) / 1000));
    const age = ui.secondsAgo.replace('{sec}', String(sec));
    const badge = LOCALE_BADGE[entry.locale] ?? 'EN';
    return `<li class="public-room-item">
      <div class="public-room-meta">
        <code class="room-code" data-testid="public-room-code">${escapeHtml(entry.code)}</code>
        <span class="room-locale">${badge}</span>
        <span class="room-age">${escapeHtml(age)}</span>
      </div>
      <button type="button" class="primary" data-action="join-public-room" data-room-id="${escapeHtml(entry.roomId)}" data-testid="join-public-btn">${escapeHtml(ui.joinShort)}</button>
    </li>`;
  }).join('');

  return `<div class="stack public-board">
    <p class="public-hint">${escapeHtml(ui.publicRoomsHint)}</p>
    ${rows ? `<ul class="public-room-list" data-testid="public-room-list">${rows}</ul>` : statusLine}
    <div class="row public-board-actions">
      ${button('create-public-room', ui.createPublicRoom, 'plus', ctx.publicEntries.length === 0 ? 'primary' : '')}
      ${button('refresh-public-rooms', ui.refresh, 'history', 'quiet')}
    </div>
  </div>`;
}

export function renderInvitation(ctx: PanelRenderContext): string {
  if (!ctx.session) return '';
  const msg = getMessages(ctx.locale);
  return `<div class="invitation">
      ${ctx.session.qrSvg ? `<div class="qr" data-testid="invite-qr">${ctx.session.qrSvg}</div>` : ''}
      <p>${msg.inviteQrHint}</p>
      <input class="url" data-testid="invite-url-input" aria-label="${msg.copyInvite}" value="${escapeHtml(ctx.session.inviteUrl)}" readonly>
      ${button('copy-invite', ctx.inviteCopied ? msg.copiedInvite : msg.copyInvite, ctx.inviteCopied ? 'check' : 'link', 'primary')}
    </div>`;
}

function activeBrokerUrls(ctx: PanelRenderContext): string[] {
  const custom = ctx.mqttBrokersDraft
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (custom.length > 0) return custom;
  const idx = ctx.session
    ? selectPinnedBrokerIndex(ctx.session.roomId, DEFAULT_MQTT_BROKERS.length)
    : 0;
  return [DEFAULT_MQTT_BROKERS[idx]];
}

// Only include fields safe for a player to paste into a bug report.
export function buildDiagnostics(ctx: PanelRenderContext): string {
  const { session } = ctx;
  const state = session?.sync.getState();
  return JSON.stringify({
    viewport: typeof innerWidth === 'number' ? [innerWidth, innerHeight] : null,
    language: ctx.locale,
    room: session?.roomId,
    role: session?.sync.getLocalRole(),
    transport: session?.transportStatus ?? 'disconnected',
    mqttBrokers: activeBrokerUrls(ctx),
    peers: session?.greetedPeers.size,
    round: state?.round,
    phase: state?.phase,
    rematch: state?.status === 'finished' ? session?.sync.getRematchStatus() : undefined,
    actions: state?.actionCount,
    pendingAction: state?.pendingActionPlayer,
    committed: state && [!!state.commits.P1, !!state.commits.P2],
    revealed: state && [!!state.reveals.P1, !!state.reveals.P2],
    selection: ctx.selection.mode,
    platform: navigator.userAgent,
    sync: session?.syncReconciling ? 'reconciling' : 'idle',
    stateHash: session?.stateHash,
    lastError: ctx.lastError || null,
  }, null, 2);
}

export function renderDebugContent(ctx: PanelRenderContext): string {
  const msg = getMessages(ctx.locale);
  const ui = getUiCopy(ctx.locale);
  const selected = new Set(activeBrokerUrls(ctx));
  const brokerChecks = DEFAULT_MQTT_BROKERS.map((url) => {
    const label = new URL(url).host;
    return `<label class="check-row"><input type="checkbox" data-field="mqtt-broker-toggle" value="${escapeHtml(url)}"${selected.has(url) ? ' checked' : ''}>${escapeHtml(label)}</label>`;
  }).join('');
  return `<div class="stack">
      <pre data-testid="diagnostics">${escapeHtml(buildDiagnostics(ctx))}</pre>
      ${button('copy-debug', ui.copyDebug, 'copy')}
      ${ctx.session && !ctx.isBot ? button('switch-mqtt', msg.switchToMqtt) : ''}
      <label>WebRTC timeout (ms)
        <input type="number" min="50" step="100" data-field="webrtc-timeout" value="${escapeHtml(ctx.webrtcTimeoutDraft)}">
      </label>
      <fieldset class="stack">
        <legend>MQTT WSS brokers</legend>
        ${brokerChecks}
        <input data-field="mqtt-brokers" placeholder="Auto (1 pinned per room)" value="${escapeHtml(ctx.mqttBrokersDraft)}">
      </fieldset>
    </div>`;
}

const BOT_LABELS: Record<BotDifficulty, 'botEasy' | 'botMedium' | 'botHard'> = {
  easy: 'botEasy',
  medium: 'botMedium',
  hard: 'botHard',
};

const BOT_DESCRIPTIONS: Record<BotDifficulty, 'botEasyDesc' | 'botMediumDesc' | 'botHardDesc'> = {
  easy: 'botEasyDesc',
  medium: 'botMediumDesc',
  hard: 'botHardDesc',
};

function renderBotMenu(ctx: PanelRenderContext): string {
  const ui = getUiCopy(ctx.locale);
  const choices = BOT_DIFFICULTIES.map((difficulty) => {
    const label = ui[BOT_LABELS[difficulty]];
    const desc = ui[BOT_DESCRIPTIONS[difficulty]];
    return `<button type="button" class="quiet" data-action="start-bot" data-difficulty="${difficulty}" data-testid="bot-${difficulty}-btn">
      <span>${escapeHtml(label)}</span><small>${escapeHtml(desc)}</small></button>`;
  }).join('');
  return `<div class="stack bot-menu">
      <p>${escapeHtml(ui.practiceBotHint)}</p>
      <strong>${escapeHtml(ui.botPickDifficulty)}</strong>
      ${choices}
    </div>`;
}

export function renderPanelContent(current: Panel, ctx: PanelRenderContext): string {
  const msg = getMessages(ctx.locale);
  const ui = getUiCopy(ctx.locale);
  switch (current) {
    case 'menu':
      return `<div class="menu stack">
          <label>${icon('language')}${msg.languageLabel}
            <select data-testid="locale-select">${SUPPORTED_LOCALES.map(loc =>
              `<option value="${loc}"${loc === ctx.locale ? ' selected' : ''}>${getLocaleLabel(loc)}</option>`).join('')}</select>
          </label>
          ${button('help', ui.help, 'help', 'quiet')}
          ${ctx.session?.started ? button('invite', ui.invite, 'link', 'quiet') : ''}
          <label>${icon('place')}${msg.wobbleLabel}
            <input id="wobble-slider" type="range" min="0" max="25" value="${ctx.wobbleValue}">
          </label>
          ${button('debug', ui.debug, 'debug', 'quiet')}
          ${ctx.session ? button('leave', ui.leaveRoom, 'leave', 'quiet danger') : ''}
        </div>`;
    case 'help':
    case 'rules': {
      const rules = current === 'rules';
      const sections = rules ? getHelp(ctx.locale).rules : getHelp(ctx.locale).howTo;
      return `<div class="tabs">
          ${button('help', ui.howToPlay, undefined, rules ? 'quiet' : 'current')}
          ${button('rules', msg.rulesHeading, undefined, rules ? 'current' : 'quiet')}
        </div>
        <ol class="guide">${sections.map(([name, text]) =>
          `<li><strong>${escapeHtml(name)}</strong><p>${escapeHtml(text)}</p></li>`).join('')}</ol>
        ${rules ? shapes.map(shape => `<div class="reference">${renderObjectSvg(shape, { width: 62, height: 56 })}
          <div><strong>${msg.objects[shape].name}</strong><p>${msg.objects[shape].shortDesc}</p></div></div>`).join('') : ''}`;
    }
    case 'debug': return renderDebugContent(ctx);
    case 'join':
      return `<form class="stack">
          <input data-testid="join-url-input" aria-label="${ui.pasteInvite}" placeholder="${ui.pasteInvite}" value="${escapeHtml(ctx.joinInputDraft)}" autocomplete="off" autocapitalize="off" spellcheck="false">
          <div class="join-error" role="alert"></div>
          ${button('join-room', msg.joinRoom, 'join', 'primary')}
          ${button('create-room', ui.orCreate, undefined, 'quiet room-switch')}
        </form>`;
    case 'invite': return renderInvitation(ctx);
    case 'public': return renderPublicBoard(ctx);
    case 'bot': return renderBotMenu(ctx);
    case 'leave':
      return `<p>${ui.leaveConfirm}</p><div class="row">${button('close', ui.cancel)}${button('home', ui.leaveRoom, 'leave', 'danger')}</div>`;
    case 'history': {
      const events = ctx.session?.sync.getState().history ?? [];
      return `<ol class="history" data-testid="history-log">${events.length ?
        [...events].reverse().map(ev => `<li>${escapeHtml(formatHistoryEvent(ctx.locale, ev))}</li>`).join('') :
        `<li>${msg.emptyLog}</li>`}</ol>`;
    }
  }
}
