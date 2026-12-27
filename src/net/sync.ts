import { verifyCommitHash } from '../game/crypto.ts';
import {
  applyGameOp,
  createInitialGameState,
  submitRpsCommit,
  submitRpsReveal,
  validateGameState,
} from '../game/engine.ts';
import { canonicalizeJson, computeStateHash } from '../game/hash.ts';
import {
  CommitTamperError,
  GameRuleError,
  type GameOp,
  type GamePhase,
  type GameState,
  type PlayerId,
} from '../game/types.ts';
import type { WireMessage } from './types.ts';

export type RematchStatus = 'idle' | 'sent' | 'received' | 'accepted' | 'declined';
type RematchMessage = Extract<WireMessage, { type: 'rematch' }>;

const PHASE_RANK: Record<GamePhase, number> = {
  rps_commit: 0,
  rps_reveal: 1,
  action: 2,
  finished: 3,
};

export function generateClientId(bytes = 16): string {
  if (!Number.isInteger(bytes) || bytes < 8) {
    throw new RangeError('Client ID byte length must be an integer >= 8');
  }
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    out += buf[i].toString(16).padStart(2, '0');
  }
  return out;
}

function isPlayerId(value: unknown): value is PlayerId {
  return value === 'P1' || value === 'P2';
}

function isWireMessageShape(raw: unknown): raw is WireMessage {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.clientId !== 'string' || record.clientId.length === 0) {
    return false;
  }
  if (!isPlayerId(record.sender)) {
    return false;
  }
  if (record.matchId !== undefined && (typeof record.matchId !== 'string' || !/^[a-f0-9]{32}$/.test(record.matchId))) {
    return false;
  }
  if (record.type === 'rematch') {
    return typeof record.requestId === 'string' && /^[a-f0-9]{32}$/.test(record.requestId) &&
      (record.decision === 'request' || record.decision === 'accept' || record.decision === 'decline');
  }
  return (
    record.type === 'hello' ||
    record.type === 'delta' ||
    record.type === 'heartbeat_hash' ||
    record.type === 'sync_request' ||
    record.type === 'sync_state'
  );
}

function compareProgress(a: GameState, b: GameState): number {
  if (a.round !== b.round) {
    return a.round > b.round ? 1 : -1;
  }
  const rankA = PHASE_RANK[a.phase];
  const rankB = PHASE_RANK[b.phase];
  if (rankA !== rankB) {
    return rankA > rankB ? 1 : -1;
  }
  if (a.actionCount !== b.actionCount) {
    return a.actionCount > b.actionCount ? 1 : -1;
  }
  return 0;
}

export interface SyncControllerOptions {
  initialState: GameState;
  localRole: PlayerId;
  localClientId?: string;
  sendMessage: (message: WireMessage) => Promise<void> | void;
  onStateChange?: (state: GameState, stateHash: string) => void;
  onRoleChange?: (role: PlayerId) => void;
  onRematchChange?: () => void;
  onError?: (error: Error) => void;
}

export class SyncController {
  private localState: GameState;
  private localHash = '';
  private localRole: PlayerId;
  private readonly localClientId: string;
  private seq = 0;
  private matchId?: string;
  private rematchStatus: RematchStatus = 'idle';
  private requestId = '';
  private readonly onRematchChange?: () => void;
  private distinctRoleHandshakeCompleted = false;
  private readonly sendMessageFn: (message: WireMessage) => Promise<void> | void;
  private readonly onStateChangeFn?: (state: GameState, stateHash: string) => void;
  private readonly onRoleChangeFn?: (role: PlayerId) => void;
  private readonly onErrorFn?: (error: Error) => void;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: SyncControllerOptions) {
    this.localState = options.initialState;
    this.localRole = options.localRole;
    this.localClientId = options.localClientId ?? generateClientId();
    this.sendMessageFn = options.sendMessage;
    this.onStateChangeFn = options.onStateChange;
    this.onRoleChangeFn = options.onRoleChange;
    this.onRematchChange = options.onRematchChange;
    this.onErrorFn = options.onError;
  }

  getState(): GameState {
    return this.localState;
  }

  getLocalRole(): PlayerId {
    return this.localRole;
  }

  getClientId(): string {
    return this.localClientId;
  }

  getSeq(): number {
    return this.seq;
  }

  getRematchStatus(): RematchStatus {
    return this.rematchStatus;
  }

  clearRematch(): void {
    this.requestId = '';
    this.rematchStatus = 'idle';
  }

  private rematchMessage(decision: RematchMessage['decision']): RematchMessage {
    return {
      type: 'rematch', matchId: this.matchId, requestId: this.requestId, decision,
      sender: this.localRole, clientId: this.localClientId, stateHash: this.localHash,
    };
  }

  async respondToRematch(decision: RematchMessage['decision']): Promise<void> {
    const message = await this.runSerialized(async () => {
      if (this.localState.status !== 'finished') return;
      await this.ensureHash();
      if (decision === 'request') {
        if (this.rematchStatus !== 'idle') return;
        this.requestId = generateClientId();
        this.rematchStatus = 'sent';
      } else {
        if (this.rematchStatus !== 'received') return;
        this.rematchStatus = decision === 'accept' ? 'accepted' : 'declined';
      }
      this.onRematchChange?.();
      return this.rematchMessage(decision);
    });
    if (!message) return;
    try {
      await this.sendMessageFn(message);
    } catch (error) {
      if (this.requestId === message.requestId) {
        this.rematchStatus = decision === 'request' ? 'idle' : 'received';
        this.onRematchChange?.();
      }
      throw error;
    }
  }

  async init(): Promise<string> {
    return this.runSerialized(() => this.ensureHash());
  }

  async getStateHash(): Promise<string> {
    return this.runSerialized(() => this.ensureHash());
  }

  async createHelloMessage(): Promise<WireMessage> {
    return this.runSerialized(async () => {
      const stateHash = await this.ensureHash();
      return {
        type: 'hello',
        matchId: this.matchId,
        clientId: this.localClientId,
        sender: this.localRole,
        round: this.localState.round,
        stateHash,
      };
    });
  }

  async onPeerConnected(): Promise<void> {
    const hello = await this.createHelloMessage();
    await this.emitMessage(hello);
  }

  async emitHeartbeat(): Promise<void> {
    const msg = await this.runSerialized<WireMessage>(async () => {
      const stateHash = await this.ensureHash();
      return {
        type: 'heartbeat_hash',
        matchId: this.matchId,
        clientId: this.localClientId,
        sender: this.localRole,
        round: this.localState.round,
        seq: this.seq,
        stateHash,
      };
    });
    await this.emitMessage(msg);
  }

  async requestSync(): Promise<void> {
    const msg = await this.runSerialized<WireMessage>(async () => {
      const localHash = await this.ensureHash();
      return {
        type: 'sync_request',
        matchId: this.matchId,
        clientId: this.localClientId,
        sender: this.localRole,
        localHash,
        round: this.localState.round,
        seq: this.seq,
      };
    });
    await this.emitMessage(msg);
  }

  async submitLocalOp(op: GameOp): Promise<{ state: GameState; stateHash: string }> {
    const outgoing: WireMessage[] = [];
    const result = await this.runSerialized(async () => {
      if (op.playerId !== this.localRole) {
        throw new GameRuleError(
          `Local operation playerId (${op.playerId}) does not match local role (${this.localRole})`,
          'INVALID_LOCAL_SENDER',
        );
      }
      const prevHash = await this.ensureHash();
      const nextState = await applyGameOp(this.localState, op);
      const nextHash = await computeStateHash(nextState);
      this.localState = nextState;
      this.localHash = nextHash;
      this.seq += 1;
      this.onStateChangeFn?.(nextState, nextHash);
      outgoing.push({
        type: 'delta',
        matchId: this.matchId,
        clientId: this.localClientId,
        sender: this.localRole,
        seq: this.seq,
        op,
        prevHash,
        stateHash: nextHash,
      });
      return { state: nextState, stateHash: nextHash };
    });

    for (let i = 0; i < outgoing.length; i += 1) {
      await this.emitMessage(outgoing[i]);
    }
    return result;
  }

  async handleIncomingMessage(raw: unknown): Promise<void> {
    if (!isWireMessageShape(raw)) {
      return;
    }
    if (raw.clientId === this.localClientId) {
      return;
    }

    const outgoing: WireMessage[] = [];
    await this.runSerialized(async () => {
      const localHash = await this.ensureHash();
      await this.processMessage(raw, localHash, outgoing);
    });

    for (let i = 0; i < outgoing.length; i += 1) {
      await this.emitMessage(outgoing[i]);
    }
  }

  private async ensureHash(): Promise<string> {
    if (this.localHash.length === 0) {
      this.localHash = await computeStateHash(this.localState);
    }
    return this.localHash;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async emitMessage(message: WireMessage): Promise<void> {
    try {
      await this.sendMessageFn(message);
    } catch (err) {
      this.onErrorFn?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private buildSyncRequest(localHash: string): WireMessage {
    return {
      type: 'sync_request',
      matchId: this.matchId,
      clientId: this.localClientId,
      sender: this.localRole,
      localHash,
      round: this.localState.round,
      seq: this.seq,
    };
  }

  private buildSyncState(stateHash: string): WireMessage {
    return {
      type: 'sync_state',
      matchId: this.matchId,
      clientId: this.localClientId,
      sender: this.localRole,
      state: this.localState,
      stateHash,
    };
  }

  private buildHeartbeat(stateHash: string): WireMessage {
    return {
      type: 'heartbeat_hash',
      matchId: this.matchId,
      clientId: this.localClientId,
      sender: this.localRole,
      round: this.localState.round,
      seq: this.seq,
      stateHash,
    };
  }

  private startMatch(id: string, state: GameState, hash: string): void {
    this.matchId = id;
    this.clearRematch();
    this.localState = state;
    this.localHash = hash;
    this.onStateChangeFn?.(state, hash);
  }

  private async receiveRematch(msg: RematchMessage, outgoing: WireMessage[]): Promise<void> {
    if (this.localState.status !== 'finished' || msg.sender === this.localRole ||
        msg.stateHash !== this.localHash || msg.requestId === this.matchId) return;
    if (msg.decision === 'request') {
      if (this.rematchStatus === 'idle') {
        this.requestId = msg.requestId;
        this.rematchStatus = 'received';
      } else if (this.rematchStatus === 'sent' && this.localRole === 'P2') {
        // Crossing offers mean both players agreed. Use P1's request on both devices.
        this.requestId = msg.requestId;
        this.rematchStatus = 'accepted';
        outgoing.push(this.rematchMessage('accept'));
      } else return;
      this.onRematchChange?.();
      return;
    }
    if (this.rematchStatus !== 'sent' || this.requestId !== msg.requestId) return;
    if (msg.decision === 'decline') {
      this.rematchStatus = 'declined';
      this.onRematchChange?.();
      return;
    }
    const fresh = createInitialGameState(this.localState.roomId);
    const hash = await computeStateHash(fresh);
    if (this.requestId !== msg.requestId) return;
    this.startMatch(msg.requestId, fresh, hash);
    outgoing.push(this.buildSyncState(hash));
  }

  private async processMessage(
    msg: WireMessage,
    localHash: string,
    outgoing: WireMessage[],
  ): Promise<void> {
    const changingMatch = msg.matchId !== this.matchId;
    if (changingMatch) {
      // A reloaded tab starts with no match ID. Send it the active game even
      // if both boards are empty and their state hashes happen to match.
      if (!msg.matchId && (msg.type === 'hello' || msg.type === 'sync_request')) {
        outgoing.push(this.buildSyncState(localHash));
        return;
      }
      const rejoining = !this.matchId && this.localState.round === 1 &&
        this.localState.phase === 'rps_commit' && !this.localState.commits[this.localRole];
      const agreed = this.rematchStatus === 'accepted' && msg.matchId === this.requestId;
      if (!msg.matchId || (!agreed && !rejoining)) return;
      if (msg.type !== 'sync_state') {
        if (msg.type === 'hello' || msg.type === 'delta') {
          outgoing.push({ ...this.buildSyncRequest(localHash), matchId: msg.matchId });
        }
        return;
      }
    }

    if (msg.type === 'rematch') {
      await this.receiveRematch(msg, outgoing);
      return;
    }

    if (msg.type === 'hello') {
      if (msg.sender === this.localRole) {
        const oldRole = this.localRole;
        const resolvedRole: PlayerId = this.localClientId < msg.clientId ? 'P1' : 'P2';
        if (resolvedRole !== oldRole) {
          this.localRole = resolvedRole;
          this.distinctRoleHandshakeCompleted = true;
          if (
            this.localState.round === 1 &&
            this.localState.phase === 'rps_commit' &&
            this.localState.commits[oldRole] !== null
          ) {
            this.localState = createInitialGameState(this.localState.roomId);
            this.localHash = await computeStateHash(this.localState);
            localHash = this.localHash;
            this.onStateChangeFn?.(this.localState, this.localHash);
          }
          this.onRoleChangeFn?.(resolvedRole);
        }
      } else {
        this.distinctRoleHandshakeCompleted = true;
      }
      if (msg.stateHash !== localHash) {
        if (msg.round < this.localState.round) {
          outgoing.push(this.buildSyncState(localHash));
        } else {
          outgoing.push(this.buildSyncRequest(localHash));
        }
      }
      return;
    }

    if (msg.type === 'delta') {
      if (
        (msg.sender !== 'P1' && msg.sender !== 'P2') ||
        typeof msg.op !== 'object' ||
        msg.op === null ||
        msg.op.playerId !== msg.sender
      ) {
        this.onErrorFn?.(new Error('Rejected delta: op.playerId does not match sender'));
        return;
      }

      if (msg.sender === this.localRole) {
        if (this.distinctRoleHandshakeCompleted) {
          this.onErrorFn?.(
            new Error(`Rejected delta claiming local role (${this.localRole})`),
          );
        }
        return;
      }

      if (msg.prevHash === localHash) {
        try {
          const nextState = await applyGameOp(this.localState, msg.op);
          const nextHash = await computeStateHash(nextState);
          if (nextHash !== msg.stateHash) {
            outgoing.push(this.buildSyncRequest(localHash));
            return;
          }
          this.localState = nextState;
          this.localHash = nextHash;
          this.distinctRoleHandshakeCompleted = true;
          this.onStateChangeFn?.(nextState, nextHash);
        } catch (err) {
          this.onErrorFn?.(err instanceof Error ? err : new Error(String(err)));
          outgoing.push(this.buildSyncRequest(localHash));
        }
        return;
      }

      const canApplyCommutativeCommit =
        msg.op.type === 'rps_commit' &&
        this.localState.status === 'playing' &&
        this.localState.phase === 'rps_commit' &&
        this.localState.round === msg.op.round &&
        this.localState.commits[msg.sender] === null;

      const canApplyCommutativeReveal =
        msg.op.type === 'rps_reveal' &&
        this.localState.status === 'playing' &&
        this.localState.phase === 'rps_reveal' &&
        this.localState.round === msg.op.round &&
        this.localState.reveals[msg.sender] === null;

      const canApplyCommutativeForfeit =
        msg.op.type === 'rps_forfeit' &&
        this.localState.status === 'playing' &&
        this.localState.phase === 'rps_commit' &&
        this.localState.round === msg.op.round &&
        this.localState.commits[msg.sender] === null;

      if (canApplyCommutativeCommit || canApplyCommutativeReveal || canApplyCommutativeForfeit) {
        try {
          const nextState = await applyGameOp(this.localState, msg.op);
          const nextHash = await computeStateHash(nextState);
          this.localState = nextState;
          this.localHash = nextHash;
          this.distinctRoleHandshakeCompleted = true;
          this.onStateChangeFn?.(nextState, nextHash);
          outgoing.push(this.buildHeartbeat(nextHash));
        } catch (err) {
          this.onErrorFn?.(err instanceof Error ? err : new Error(String(err)));
          outgoing.push(this.buildSyncRequest(localHash));
        }
        return;
      }

      outgoing.push(this.buildSyncRequest(localHash));
      return;
    }

    if (msg.type === 'heartbeat_hash') {
      if (msg.stateHash !== localHash) {
        if (msg.round < this.localState.round) {
          outgoing.push(this.buildSyncState(localHash));
        } else {
          outgoing.push(this.buildSyncRequest(localHash));
        }
      }
      return;
    }

    if (msg.type === 'sync_request') {
      outgoing.push(this.buildSyncState(localHash));
      return;
    }

    if (msg.type === 'sync_state') {
      if (!validateGameState(msg.state)) {
        this.onErrorFn?.(new Error('Rejected invalid sync_state payload'));
        return;
      }
      if (msg.state.roomId !== this.localState.roomId) {
        this.onErrorFn?.(
          new Error(
            `Rejected sync_state for mismatched roomId (${msg.state.roomId} !== ${this.localState.roomId})`,
          ),
        );
        return;
      }
      const verifiedHash = await computeStateHash(msg.state);
      if (verifiedHash !== msg.stateHash) {
        this.onErrorFn?.(new Error('Rejected sync_state with mismatched stateHash'));
        return;
      }

      const players: readonly PlayerId[] = ['P1', 'P2'];
      for (let i = 0; i < players.length; i += 1) {
        const p = players[i];
        const reveal = msg.state.reveals[p];
        if (reveal !== null) {
          const commitHash = msg.state.commits[p];
          if (
            commitHash === null ||
            !(await verifyCommitHash(
              msg.state.roomId,
              msg.state.round,
              p,
              reveal.move,
              reveal.nonce,
              commitHash,
            ))
          ) {
            this.onErrorFn?.(
              new CommitTamperError(
                `Rejected sync_state with tampered RPS reveal for ${p}`,
              ),
            );
            return;
          }
        }
      }

      if (changingMatch && msg.matchId) {
        if (this.localState.status === 'finished' && this.requestId !== msg.matchId) return;
        this.startMatch(msg.matchId, msg.state, verifiedHash);
        return;
      }
      if (verifiedHash === localHash) {
        return;
      }

      if (this.canAttemptCommutativeRpsMerge(this.localState, msg.state)) {
        const mergeResult = await this.tryCommutativeRpsMerge(this.localState, msg.state);
        if (mergeResult.kind === 'tampered') {
          this.onErrorFn?.(mergeResult.error);
          return;
        }
        if (mergeResult.kind === 'ok') {
          const merged = mergeResult.state;
          const mergedHash = await computeStateHash(merged);
          if (mergedHash !== localHash) {
            this.localState = merged;
            this.localHash = mergedHash;
            this.onStateChangeFn?.(merged, mergedHash);
            if (mergedHash !== verifiedHash) {
              outgoing.push(this.buildSyncState(mergedHash));
            }
            return;
          }
          if (mergedHash !== verifiedHash) {
            outgoing.push(this.buildSyncState(mergedHash));
            return;
          }
        }
      }

      const cmp = compareProgress(msg.state, this.localState);
      const remoteWins =
        cmp > 0 || (cmp === 0 && msg.sender === 'P1' && this.localRole !== 'P1');
      if (remoteWins) {
        this.localState = msg.state;
        this.localHash = verifiedHash;
        this.onStateChangeFn?.(msg.state, verifiedHash);
      } else {
        outgoing.push(this.buildSyncState(localHash));
      }
    }
  }

  private canAttemptCommutativeRpsMerge(local: GameState, remote: GameState): boolean {
    if (local.status !== 'playing' || remote.status !== 'playing') {
      return false;
    }
    if (local.roomId !== remote.roomId || local.round !== remote.round) {
      return false;
    }
    if (local.actionCount !== remote.actionCount) {
      return false;
    }
    const localIsRps = local.phase === 'rps_commit' || local.phase === 'rps_reveal';
    const remoteIsRps = remote.phase === 'rps_commit' || remote.phase === 'rps_reveal';
    if (!localIsRps || !remoteIsRps) {
      return false;
    }
    if (
      canonicalizeJson(local.players) !== canonicalizeJson(remote.players) ||
      canonicalizeJson(local.history) !== canonicalizeJson(remote.history)
    ) {
      return false;
    }
    const p1CommitConflict =
      local.commits.P1 !== null &&
      remote.commits.P1 !== null &&
      local.commits.P1 !== remote.commits.P1;
    const p2CommitConflict =
      local.commits.P2 !== null &&
      remote.commits.P2 !== null &&
      local.commits.P2 !== remote.commits.P2;
    return !p1CommitConflict && !p2CommitConflict;
  }

  private async tryCommutativeRpsMerge(
    local: GameState,
    remote: GameState,
  ): Promise<
    | { kind: 'ok'; state: GameState }
    | { kind: 'tampered'; error: Error }
    | { kind: 'skip' }
  > {
    let merged = local;
    const players: readonly PlayerId[] = ['P1', 'P2'];

    try {
      for (let i = 0; i < players.length; i += 1) {
        const playerId = players[i];
        const remoteCommit = remote.commits[playerId];
        if (
          merged.phase === 'rps_commit' &&
          merged.commits[playerId] === null &&
          remoteCommit !== null
        ) {
          merged = submitRpsCommit(merged, {
            playerId,
            round: merged.round,
            commitHash: remoteCommit,
          });
        }
      }

      if (merged.phase === 'rps_reveal') {
        for (let i = 0; i < players.length; i += 1) {
          const playerId = players[i];
          const remoteReveal = remote.reveals[playerId];
          if (
            merged.phase === 'rps_reveal' &&
            merged.reveals[playerId] === null &&
            remoteReveal !== null
          ) {
            merged = await submitRpsReveal(merged, {
              playerId,
              round: merged.round,
              move: remoteReveal.move,
              nonce: remoteReveal.nonce,
            });
          }
        }
      }
      return { kind: 'ok', state: merged };
    } catch (err) {
      if (err instanceof CommitTamperError) {
        return { kind: 'tampered', error: err };
      }
      return { kind: 'skip' };
    }
  }
}
