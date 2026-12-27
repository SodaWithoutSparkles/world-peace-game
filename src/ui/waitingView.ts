import { getUiCopy, type Locale } from '../i18n/messages.ts';
import { renderInvitation, type PanelRenderContext } from './panels.ts';
import type { RoomSession } from './session.ts';
import { remainingSec } from './timers.ts';
import { button, countdownTag, escapeHtml } from './views.ts';

export function renderWaitingHost(
  locale: Locale,
  session: RoomSession,
  ctx: PanelRenderContext,
  now: number,
  menuButton: string,
): string {
  const ui = getUiCopy(locale);
  const statusLine = session.transportStatus === 'error'
    ? button('retry', ui.retry)
    : session.connectWaitingPeer
      ? `<p class="waiting-text" role="status">${ui.waiting}</p>`
      : `<p class="waiting-text" role="status">${ui.waiting}</p><p class="connect-meta">${ui.connectingVia.replace('{method}', session.connectMethod ?? 'WebRTC')}${countdownTag('connect', remainingSec(session.connectDeadlineMs, now))}</p>`;

  const published = !!session.lobbyPublisher?.isActive();
  const publishControls = `<div class="publish-controls">
    ${published
      ? `<p class="publish-status" role="status">${escapeHtml(ui.publishedRoomHint).replace('{code}', `<code>${escapeHtml(session.shortCode)}</code>`)}</p>${button('unpublish-room', ui.unpublishRoom, 'close', 'quiet')}`
      : session.lobbyPublishing
        ? `<p class="publish-status" role="status">${escapeHtml(ui.publishingRoom)}</p>`
        : `${session.lobbyError ? `<p class="publish-status danger" role="alert">${escapeHtml(ui.publishFailed)}</p>` : ''}${button('publish-room', ui.publishRoom, 'link')}`}
  </div>`;

  return `<nav>${button('home', ui.back, 'back', 'icon-btn')}${menuButton}</nav>
    <section class="waiting"><h2>${ui.inviteFriend}</h2>
    ${renderInvitation(ctx)}
    ${publishControls}
    ${statusLine}
    ${button('join', ui.orJoin, undefined, 'quiet room-switch')}
    </section>`;
}
