import { computeCommitHash, generateNonce } from '../game/crypto.ts';
import type { PlayerId, RpsMove } from '../game/types.ts';
import type { RuleErrorCode } from '../i18n/messages.ts';
import type { RoomSession } from './session.ts';
import {
  classifyErrorCode,
  loadPendingRps,
  savePendingRps,
  type PendingRpsSecret,
} from './storage.ts';
import { isSessionOffline } from './timers.ts';

export interface RpsActionDeps {
  isActive: (candidate: RoomSession) => boolean;
  onRender: () => void;
  onError: (code: RuleErrorCode) => void;
  onClearError: () => void;
}

export async function maybeAutoReveal(currentSession: RoomSession, deps: RpsActionDeps): Promise<void> {
  if (!deps.isActive(currentSession)) return;
  const state = currentSession.sync.getState();
  const role = currentSession.sync.getLocalRole();

  if (state.status !== 'playing' || state.phase !== 'rps_reveal' || state.reveals[role] !== null) {
    return;
  }

  let pending = currentSession.pendingRps;
  if (!pending || pending.round !== state.round) {
    pending = loadPendingRps(currentSession.roomId, role, state.round);
    currentSession.pendingRps = pending;
  }
  if (!pending || currentSession.revealInFlight === pending) return;

  currentSession.revealInFlight = pending;
  try {
    await currentSession.sync.submitLocalOp({
      type: 'rps_reveal',
      playerId: role,
      round: state.round,
      move: pending.move,
      nonce: pending.nonce,
    });
  } catch (err) {
    if (deps.isActive(currentSession) && currentSession.pendingRps === pending) {
      deps.onError(classifyErrorCode(err));
    }
  } finally {
    if (currentSession.revealInFlight === pending) {
      currentSession.revealInFlight = null;
      if (deps.isActive(currentSession)) deps.onRender();
    }
  }
}

export async function handleRpsForfeit(
  currentSession: RoomSession,
  round: number,
  deps: RpsActionDeps,
): Promise<void> {
  const state = currentSession.sync.getState();
  const role = currentSession.sync.getLocalRole();
  const other: PlayerId = role === 'P1' ? 'P2' : 'P1';
  if (
    !deps.isActive(currentSession) ||
    isSessionOffline(currentSession) ||
    currentSession.syncReconciling ||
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
    await currentSession.sync.submitLocalOp({ type: 'rps_forfeit', playerId: role, round });
  } catch (err) {
    if (deps.isActive(currentSession)) deps.onError(classifyErrorCode(err));
  } finally {
    currentSession.rpsForfeitInFlight = false;
    if (deps.isActive(currentSession)) deps.onRender();
  }
}

export async function handleRpsPick(
  currentSession: RoomSession,
  move: RpsMove,
  deps: RpsActionDeps,
): Promise<void> {
  const state = currentSession.sync.getState();
  const role = currentSession.sync.getLocalRole();
  if (
    !deps.isActive(currentSession) ||
    isSessionOffline(currentSession) ||
    currentSession.syncReconciling ||
    currentSession.commitInFlight ||
    currentSession.rpsForfeitInFlight ||
    state.status !== 'playing' ||
    state.phase !== 'rps_commit' ||
    state.commits[role] !== null
  ) {
    return;
  }
  // The countdown tick can run late, especially in a background tab.
  if (currentSession.rpsDeadlineMs !== null && Date.now() >= currentSession.rpsDeadlineMs) {
    return handleRpsForfeit(currentSession, state.round, deps);
  }
  currentSession.commitInFlight = true;
  deps.onClearError();
  const pending: PendingRpsSecret = {
    round: state.round,
    move,
    nonce: generateNonce(16),
  };
  currentSession.pendingRps = pending;
  savePendingRps(currentSession.roomId, role, pending);
  deps.onRender();

  try {
    const commitHash = await computeCommitHash(state.roomId, state.round, role, move, pending.nonce);
    await currentSession.sync.submitLocalOp({
      type: 'rps_commit',
      playerId: role,
      round: state.round,
      commitHash,
    });
    await maybeAutoReveal(currentSession, deps);
  } catch (err) {
    if (!deps.isActive(currentSession)) return;
    const latestRole = currentSession.sync.getLocalRole();
    if (currentSession.sync.getState().commits[latestRole] === null) {
      currentSession.pendingRps = null;
      savePendingRps(currentSession.roomId, latestRole, null);
    }
    deps.onError(classifyErrorCode(err));
  } finally {
    currentSession.commitInFlight = false;
    if (deps.isActive(currentSession)) deps.onRender();
  }
}
