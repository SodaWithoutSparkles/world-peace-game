import type { GameState, PlayerId } from '../game/types.ts';
import type { TransportStatus } from '../net/types.ts';

export const DISCONNECT_TIMEOUT_MS = 30_000;
export const JOIN_TIMEOUT_MS = 30_000;
export const RPS_PICK_TIMEOUT_MS = 60_000;
export const TIP_ROTATE_MS = 6_000;

export interface TimerSessionState {
  started: boolean;
  freshHost: boolean;
  transportStatus: TransportStatus;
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
  greetedPeers: ReadonlySet<string>;
  commitInFlight: boolean;
  sync: {
    getState(): GameState;
    getLocalRole(): PlayerId;
  };
}

export interface TimerSyncResult {
  changed: boolean;
  forfeitRound: number | null;
}

export function remainingSec(deadlineMs: number | null, now = Date.now()): number | null {
  return deadlineMs === null ? null : Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

export function nextRandomTip(prev: number, ruleCount: number): number {
  if (ruleCount <= 1) return 0;
  return (prev + 1 + Math.floor(Math.random() * (ruleCount - 1))) % ruleCount;
}

export function isSessionOffline(current: Pick<TimerSessionState, 'greetedPeers' | 'transportStatus'>): boolean {
  return current.greetedPeers.size === 0 || current.transportStatus === 'error';
}

export function syncSessionTimers(
  current: TimerSessionState,
  ruleCount: number,
  now = Date.now(),
): TimerSyncResult {
  if (!current.started) {
    current.offlineDeadlineMs = null;
    current.offlineTimedOut = false;
    current.rpsDeadlineMs = null;
    current.rpsTimerKey = '';
    // One deadline covers the whole join attempt, including standby and fallback.
    if (current.freshHost || current.transportStatus === 'error' || current.connectTimedOut) {
      return { changed: false, forfeitRound: null };
    }
    current.connectDeadlineMs ??= now + JOIN_TIMEOUT_MS;
    if (now >= current.connectDeadlineMs) {
      current.connectTimedOut = true;
      return { changed: true, forfeitRound: null };
    }
    if (now >= current.tipNextAtMs) {
      current.tipIndex = nextRandomTip(current.tipIndex, ruleCount);
      current.tipNextAtMs = now + TIP_ROTATE_MS;
      return { changed: true, forfeitRound: null };
    }
    return { changed: false, forfeitRound: null };
  }
  const state = current.sync.getState();
  if (state.status === 'finished') {
    current.offlineDeadlineMs = null;
    current.offlineTimedOut = false;
    current.rpsDeadlineMs = null;
    current.rpsTimerKey = '';
    return { changed: false, forfeitRound: null };
  }
  if (isSessionOffline(current)) {
    current.rpsDeadlineMs = null;
    current.rpsTimerKey = '';
    if (current.offlineDeadlineMs === null) {
      current.offlineDeadlineMs = now + DISCONNECT_TIMEOUT_MS;
      current.offlineTimedOut = false;
    } else if (!current.offlineTimedOut && now >= current.offlineDeadlineMs) {
      current.offlineTimedOut = true;
      return { changed: true, forfeitRound: null };
    }
    return { changed: false, forfeitRound: null };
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
    return { changed: false, forfeitRound: null };
  }
  const key = `${state.round}:${state.history.length}`;
  if (current.rpsTimerKey !== key || current.rpsDeadlineMs === null) {
    current.rpsTimerKey = key;
    current.rpsDeadlineMs = now + RPS_PICK_TIMEOUT_MS;
  } else if (now >= current.rpsDeadlineMs && !current.rpsForfeitInFlight) {
    return { changed: false, forfeitRound: state.round };
  }
  return { changed: false, forfeitRound: null };
}

export function updateCountdownElements(
  sheet: ParentNode,
  current: Pick<TimerSessionState, 'connectDeadlineMs' | 'offlineDeadlineMs' | 'rpsDeadlineMs'>,
  now = Date.now(),
): void {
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
