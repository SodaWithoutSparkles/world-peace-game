import type { BotDifficulty } from '../bot/bot.ts';
import { CASTLE_CHARS, MAX_OBJECTS_PER_PLAYER, type GameState, type ObjectType, type PlayerId, type RpsMove } from '../game/types.ts';
import { getHelp } from '../i18n/help.ts';
import { getMessages, getUiCopy, type Locale } from '../i18n/messages.ts';
import { P1_COLOR, P2_COLOR, renderBattlefieldSvg, renderLogoSvg, renderObjectSvg } from '../svg/sprites.ts';
import { renderAttackFx, type AttackFx } from '../svg/attackFx.ts';
import { hand, icon, lobbyScene } from './art.ts';
import type { RematchStatus } from '../net/sync.ts';

export const shapes: readonly ObjectType[] = ['wall', 'shield', 'gun', 'bomb'];
const moves: readonly RpsMove[] = ['rock', 'paper', 'scissors'];

export type Selection =
  | { mode: 'idle' | 'picker' | 'upgrade' | 'attack' }
  | { mode: 'place'; shape: ObjectType }
  | { mode: 'target'; attacker: string };

export function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function button(action: string, label: string, symbol?: Parameters<typeof icon>[0], style = '', testId = action + '-btn'): string {
  return `<button type="button" data-action="${action}" data-testid="${testId}" class="${style}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
    ${symbol ? icon(symbol) : ''}${style === 'icon-btn' ? '' : escapeHtml(label)}</button>`;
}

declare const __APP_VERSION__: string | undefined;

const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

export function renderHome(locale: Locale, loading: boolean): string {
  const msg = getMessages(locale);
  const ui = getUiCopy(locale);
  return `<section class="home">
    <h1 aria-label="${msg.appTitle}">${renderLogoSvg()}</h1>
    <p class="tagline">${ui.lobbyTagline}</p>
    ${lobbyScene()}
    <div class="row home-actions">${loading ? ui.connecting :
      button('create-room', msg.createRoom, 'plus', 'primary') + button('join', msg.joinRoom, 'join')}</div>
    ${loading ? '' : `<div class="row home-secondary">${button('public', ui.publicRooms, 'link', 'quiet')}${button('practice-bot', ui.practiceBot, 'attack', 'quiet')}${button('help', ui.help, 'help', 'quiet')}</div>`}
  </section>
  <footer class="home-footer">
    ${appVersion ? `<span class="version">${escapeHtml(appVersion)}</span>` : '<span></span>'}
    <a class="attribution" href="https://github.com/SodaWithoutSparkles" target="_blank" rel="noopener noreferrer">© 2026 SodaWithoutSparkles</a>
  </footer>`;
}

export type CountdownKind = 'offline' | 'rps' | 'connect';

export function countdownTag(kind: CountdownKind, sec: number | null | undefined): string {
  return sec !== null && sec !== undefined && sec > 0
    ? ` <span class="countdown" data-countdown="${kind}">${sec}s</span>`
    : '';
}

export interface ConnectingView {
  locale: Locale;
  method: 'WebRTC' | 'MQTT' | 'WebRTC + MQTT' | null;
  countdownSec: number | null;
  waitingPeer: boolean;
  failed: boolean;
  timedOut: boolean;
  tipIndex: number;
}

export function renderConnecting(view: ConnectingView): string {
  const ui = getUiCopy(view.locale);
  const rules = getHelp(view.locale).rules;
  const [title, body] = rules[((view.tipIndex % rules.length) + rules.length) % rules.length];
  const heading = view.failed ? getMessages(view.locale).errors.NetworkError
    : view.timedOut ? ui.connectionTimeout
    : ui.connecting;
  const meta = view.failed || view.timedOut ? ''
    : view.waitingPeer ? `${ui.connectingWaitPeer.replace('{method}', view.method ?? 'MQTT')}${countdownTag('connect', view.countdownSec)}`
    : view.method ? `${ui.connectingVia.replace('{method}', view.method)}${countdownTag('connect', view.countdownSec)}`
    : ui.connecting;
  const actions = view.failed || view.timedOut
    ? `<div class="row">${button('retry', ui.retry, undefined, 'primary')}${button('invite', ui.invite, 'link')}${button('home', ui.leaveRoom, 'leave', 'quiet')}</div>`
    : '';
  return `<section class="waiting connecting-screen">
    <h2>${escapeHtml(heading)}</h2>
    ${meta ? `<p class="connect-meta" role="status">${meta}</p>` : ''}
    ${actions}
    <aside class="loading-tip" data-action="next-tip" role="button" tabindex="0">
      <small>${escapeHtml(ui.tipLabel)}</small>
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(body)}</p>
    </aside>
  </section>`;
}

interface Turn {
  locale: Locale;
  state: GameState;
  role: PlayerId;
  selection: Selection;
  wobble: number;
  portrait: boolean;
  committing: boolean;
  canRetryReveal: boolean;
  offline: boolean;
  offlineCountdown?: number | null;
  offlineTimedOut?: boolean;
  rpsCountdown?: number | null;
  rematch?: RematchStatus;
  attackFx?: AttackFx | null;
  reducedMotion?: boolean;
  botDifficulty?: BotDifficulty | null;
}

export function battlefield({ locale, state, role, selection, wobble, portrait, offline, attackFx, reducedMotion }: Turn): string {
  const msg = getMessages(locale);
  const player = state.players[role];
  const active = !offline && state.phase === 'action' && state.pendingActionPlayer === role;
  const mode = !active ? 'idle' : player.castle.charsBuilt !== 4 ? 'build' :
    selection.mode === 'picker' ? 'idle' : selection.mode;
  return renderBattlefieldSvg(state, {
    wobble, portrait, localRole: role, mode, paper: false,
    selectedAttackerId: selection.mode === 'target' ? selection.attacker : undefined,
    overlaySvg: attackFx
      ? renderAttackFx(attackFx, {
          localRole: role,
          portrait,
          wobble,
          elapsedMs: Date.now() - attackFx.startedAt,
          reducedMotion,
        })
      : undefined,
    labels: {
      you: msg.youBadge, opponent: msg.opponentBadge, castle: getUiCopy(locale).castle,
      slot: msg.slotLabel, objects: msg.objects,
    },
  });
}

function actionTray(turn: Turn): string {
  const { state, role, selection, locale, wobble } = turn;
  const msg = getMessages(locale);
  const ui = getUiCopy(locale);
  const player = state.players[role];
  const other = role === 'P1' ? 'P2' : 'P1';
  const ink = role === 'P1' ? P1_COLOR : P2_COLOR;
  const last = state.history.at(-1);
  const result = last?.moves ? `<span class="result" aria-label="${msg.youBadge} ${msg.rpsMoves[last.moves[role]]}, ${msg.opponentBadge} ${msg.rpsMoves[last.moves[other]]}">
    <span class="${role}">${hand(last.moves[role])}</span><span class="${other}">${hand(last.moves[other])}</span></span>` : '';
  const prompt = (text: string, controls = '', withResult = false) =>
    `<p role="status">${withResult ? result : ''}${text}</p>${controls ? `<div class="row">${controls}</div>` : ''}`;
  if (state.status === 'finished') {
    const result = `<strong data-testid="winner-banner">${state.winner === role ? msg.victoryBanner : msg.defeatBanner}</strong>`;
    const leave = button('home', ui.leaveRoom, 'leave', 'quiet');
    const status = (note: string) => `${result}<small>${note}</small>`;
    if (turn.offline || turn.rematch === 'declined') {
      return prompt(status(turn.offline ? ui.opponentLeft : ui.rematchDeclined),
        button('create-room', ui.startNewGame, 'plus', 'primary') + leave);
    }
    if (turn.rematch === 'received') {
      return prompt(status(ui.rematchOffer), button('accept-rematch', ui.accept, 'check', 'primary') +
        button('decline-rematch', ui.decline, undefined, 'quiet'));
    }
    if (turn.rematch === 'sent' || turn.rematch === 'accepted') {
      return prompt(status(turn.rematch === 'sent' ? ui.rematchWaiting : ui.connecting), leave);
    }
    return prompt(result, button('rematch', ui.rematch, 'history', 'primary') + leave);
  }
  if (turn.offline) {
    if (turn.offlineTimedOut) {
      return prompt(ui.opponentLeft, button('retry', ui.retry) +
        button('create-room', ui.startNewGame, 'plus', 'primary') +
        button('home', ui.leaveRoom, 'leave', 'quiet'));
    }
    return prompt(`${ui.disconnected}${countdownTag('offline', turn.offlineCountdown)}`,
      button('invite', ui.invite, 'link') + button('retry', ui.retry));
  }
  if (state.phase === 'rps_reveal') {
    return prompt(msg.rpsRevealingPrompt, turn.canRetryReveal ? button('manual-reveal', ui.retry) : '');
  }
  if (state.phase === 'rps_commit') {
    if (turn.committing || state.commits[role]) return prompt(msg.rpsCommittedWaiting);
    const tie = last?.kind === 'rps_tie';
    const text = tie ? ui.draw : state.commits[other] ? msg.rpsOpponentCommitted : msg.rpsPickPrompt;
    return prompt(`${text}${state.commits[other] ? countdownTag('rps', turn.rpsCountdown) : ''}`, moves.map(move =>
      `<button class="throw" data-testid="rps-${move}" data-action="rps-move" data-move="${move}">
        ${hand(move)}${msg.rpsMoves[move]}</button>`).join(''), tie);
  }
  if (state.pendingActionPlayer !== role) return prompt(msg.opponentTurnPrompt, '', true);
  if (player.castle.charsBuilt !== 4) {
    const label = ui.writeChar.replace('{char}', CASTLE_CHARS[player.castle.charsBuilt]);
    return prompt(ui.youWonRound, button('build-castle', label, 'place', 'primary'), true);
  }
  const hasWeapon = player.objects.some(obj => obj.type === 'gun' || obj.type === 'bomb');
  const lastSlot = player.objects.length === MAX_OBJECTS_PER_PLAYER - 1;
  const back = button('reset-selection', ui.back, 'back', 'quiet');
  switch (selection.mode) {
    case 'idle': {
      const actions = [
        player.objects.length < MAX_OBJECTS_PER_PLAYER ? button('place-object', ui.place, 'place') : '',
        player.objects.some(obj => obj.level < 3) ? button('upgrade-object', ui.upgrade, 'upgrade') : '',
        hasWeapon ? button('attack', ui.attack, 'attack') : '',
      ];
      if (!actions.some(Boolean)) return prompt(ui.noMoves, button('leave', ui.leaveRoom, 'leave'));
      return prompt(ui.chooseAction, actions.join(''), true);
    }
    case 'picker':
      return prompt(lastSlot && !hasWeapon ? ui.reserveWeapon : ui.chooseShape, button('reset-selection', ui.back, 'back', 'icon-btn') + shapes.map(shape => {
        const { name, shortDesc } = msg.objects[shape];
        return `<button class="shape" data-action="select-shape" data-shape="${shape}" title="${escapeHtml(shortDesc)}">
          ${renderObjectSvg(shape, { color: ink, wobble, width: 56, height: 42 })}${name}</button>`;
      }).join(''));
    case 'place':
      return prompt(`${msg.objects[selection.shape].name} · ${ui.chooseSlot}`, back);
    case 'upgrade':
      return prompt(ui.chooseUpgrade, back);
    case 'attack':
      return prompt(ui.chooseAttacker, back);
    case 'target':
      return prompt(ui.chooseTarget, back);
  }
}

export function renderMatch(turn: Turn): string {
  const { state, role, locale, botDifficulty } = turn;
  const msg = getMessages(locale);
  const ui = getUiCopy(locale);
  const botLabel = botDifficulty === 'easy' ? ui.botEasy
    : botDifficulty === 'medium' ? ui.botMedium
    : botDifficulty === 'hard' ? ui.botHard
    : '';
  const botBadge = botLabel
    ? `<span class="bot-badge" data-testid="bot-badge">${escapeHtml(ui.botBadge.replace('{difficulty}', botLabel))}</span>`
    : '';
  return `<header class="bar">
    ${renderLogoSvg()}
    <div class="bar-status"><strong data-testid="round-badge">${msg.roundLabel.replace('{round}', String(state.round))}</strong>${botBadge}</div>
    <nav>${button('history', msg.battleLogHeading, 'history', 'icon-btn')}${button('menu', getUiCopy(locale).menu, 'menu', 'icon-btn')}</nav>
  </header>
  <section class="board" data-testid="battlefield-svg">${battlefield(turn)}</section>
  <section class="tray ${role}">${actionTray(turn)}</section>`;
}
