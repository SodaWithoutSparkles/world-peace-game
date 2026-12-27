import {
  applyGameOp,
  createInitialGameState,
} from '../game/engine.ts';
import { computeStateHash } from '../game/hash.ts';
import {
  GameRuleError,
  type GameOp,
  type GameState,
  type PlayerId,
} from '../game/types.ts';
import {
  canApplyCommutativeDelta,
  canAttemptCommutativeRpsMerge,
  compareProgress,
  generateClientId,
  isWireMessageShape,
  tryCommutativeRpsMerge,
  verifySyncStatePayload,
  type RematchMessage,
  type RematchStatus,
} from './syncHelpers.ts';
import type { WireMessage } from './types.ts';

export { generateClientId, type RematchStatus };

export interface SyncControllerOptions {
  initialState: GameState;
  localRole: PlayerId;
  localClientId?: string;
  strictPeerLock?: boolean;
  storedPeerClientId?: string;
  sendMessage: (message: WireMessage) => Promise<void> | void;
  onStateChange?: (state: GameState, stateHash: string, op?: GameOp) => void;
  onRoleChange?: (role: PlayerId) => void;
  onRematchChange?: () => void;
  onError?: (error: Error) => void;
}

export class SyncController {
  private localState: GameState;
  private localHash = '';
  private localRole: PlayerId;
  private readonly localClientId: string;
  private strictPeerLock: boolean;
  private peerClientId: string | null;
  private maxRemoteDeltaSeq = 0;
  private seq = 0;
  private matchId?: string;
  private rematchStatus: RematchStatus = 'idle';
  private requestId = '';
  private pendingResetId?: string;
  private readonly onRematchChange?: () => void;
  private distinctRoleHandshakeCompleted = false;
  private readonly sendMessageFn: (message: WireMessage) => Promise<void> | void;
  private readonly onStateChangeFn?: (state: GameState, stateHash: string, op?: GameOp) => void;
  private readonly onRoleChangeFn?: (role: PlayerId) => void;
  private readonly onErrorFn?: (error: Error) => void;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: SyncControllerOptions) {
    this.localState = options.initialState;
    this.localRole = options.localRole;
    this.localClientId = options.localClientId ?? generateClientId();
    this.strictPeerLock = options.strictPeerLock ?? false;
    this.peerClientId = this.strictPeerLock ? options.storedPeerClientId ?? null : null;
    this.sendMessageFn = options.sendMessage;
    this.onStateChangeFn = options.onStateChange;
    this.onRoleChangeFn = options.onRoleChange;
    this.onRematchChange = options.onRematchChange;
    this.onErrorFn = options.onError;
  }

  enableStrictPeerLock(): void {
    this.strictPeerLock = true;
  }

  getPeerClientId(): string | null {
    return this.peerClientId;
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
    // A disconnect can separate acceptance from delivery of the new board.
    // Keep that agreement while allowing a new offer if acceptance was lost.
    if (this.rematchStatus === 'accepted') this.pendingResetId = this.requestId;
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

  private buildHello(stateHash: string): Extract<WireMessage, { type: 'hello' }> {
    return {
      type: 'hello',
      matchId: this.matchId,
      clientId: this.localClientId,
      sender: this.localRole,
      round: this.localState.round,
      stateHash,
      ...(this.strictPeerLock && { publicRoom: true }),
      ...(this.localRole === 'P1' && this.peerClientId && { selectedGuestId: this.peerClientId }),
    };
  }

  async createHelloMessage(): Promise<Extract<WireMessage, { type: 'hello' }>> {
    return this.runSerialized(async () => this.buildHello(await this.ensureHash()));
  }

  async onPeerConnected(): Promise<void> {
    const hello = await this.createHelloMessage();
    // A refreshed MQTT connection may reuse its client ID before the old
    // connection's departure arrives, so the other peer won't see a join.
    await this.emitMessage({ ...hello, requestReply: true });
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
      this.onStateChangeFn?.(nextState, nextHash, op);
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

  async handleIncomingMessage(
    raw: unknown,
    onAdmittedHello?: (needsSync?: boolean) => void,
    isPeerCurrent?: () => boolean,
  ): Promise<boolean> {
    if (!isWireMessageShape(raw)) {
      return false;
    }
    if (raw.clientId === this.localClientId) {
      return false;
    }
    const outgoing: WireMessage[] = [];
    let synced = false;
    await this.runSerialized(async () => {
      // Several candidates may arrive together when standby MQTT is promoted.
      // Check and acquire the lock in the same queue as the state transition.
      if (raw.type === 'hello') {
        if (isPeerCurrent && !isPeerCurrent()) return;
        if (raw.publicRoom) this.enableStrictPeerLock();
      }
      if (this.strictPeerLock) {
        if (raw.sender === this.localRole ||
            (this.peerClientId !== null && this.peerClientId !== raw.clientId)) return;
        if (raw.type === 'hello') {
          if (this.localRole === 'P2' && raw.selectedGuestId !== this.localClientId) {
            if (raw.publicRoom && !raw.selectedGuestId) outgoing.push(this.buildHello(await this.ensureHash()));
            return;
          }
        } else if (!this.peerClientId) {
          return;
        }
      }
      const localHash = await this.ensureHash();
      synced = await this.processMessage(raw, localHash, outgoing);
      if (raw.type === 'hello') {
        // The transport may have left or been replaced during async processing.
        // Commit the lock and notify the session in the same synchronous step.
        if (isPeerCurrent && !isPeerCurrent()) {
          outgoing.length = 0;
          return;
        }
        if (this.strictPeerLock) this.peerClientId = raw.clientId;
        if (raw.requestReply || (this.strictPeerLock && this.localRole === 'P1')) {
          outgoing.unshift(this.buildHello(this.localHash));
        }
        onAdmittedHello?.(outgoing.some((msg) => msg.type === 'sync_request'));
      }
    });

    for (let i = 0; i < outgoing.length; i += 1) {
      await this.emitMessage(outgoing[i]);
    }
    return synced;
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
    this.maxRemoteDeltaSeq = 0;
    this.clearRematch();
    this.pendingResetId = undefined;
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
  ): Promise<boolean> {
    const changingMatch = msg.matchId !== this.matchId;
    if (changingMatch) {
      // A reloaded tab starts with no match ID. Send it the active game even
      // if both boards are empty and their state hashes happen to match.
      if (
        !msg.matchId &&
        (msg.type === 'hello' ||
          msg.type === 'sync_request' ||
          msg.type === 'delta' ||
          msg.type === 'heartbeat_hash')
      ) {
        outgoing.push(this.buildSyncState(localHash));
        return false;
      }
      const rejoining = !this.matchId && this.localState.round === 1 &&
        this.localState.actionCount === 0 && this.localState.phase === 'rps_commit';
      const agreed = (this.rematchStatus === 'accepted' && msg.matchId === this.requestId) ||
        msg.matchId === this.pendingResetId;
      if (!msg.matchId || (!agreed && !rejoining)) return false;
      if (msg.type !== 'sync_state') {
        if (msg.type === 'hello' || msg.type === 'delta') {
          outgoing.push({ ...this.buildSyncRequest(localHash), matchId: msg.matchId });
        }
        return false;
      }
    }

    if (msg.type === 'rematch') {
      await this.receiveRematch(msg, outgoing);
      return false;
    }

    if (msg.type === 'hello') {
      await this.handleHello(msg, localHash, outgoing);
      return false;
    }

    if (msg.type === 'delta') {
      await this.handleDelta(msg, localHash, outgoing);
      return false;
    }

    if (msg.type === 'heartbeat_hash') {
      if (msg.stateHash !== localHash) {
        if (msg.round < this.localState.round) {
          outgoing.push(this.buildSyncState(localHash));
        } else {
          outgoing.push(this.buildSyncRequest(localHash));
        }
      }
      return false;
    }

    if (msg.type === 'sync_request') {
      outgoing.push(this.buildSyncState(localHash));
      return false;
    }

    if (msg.type === 'sync_state') {
      return this.handleSyncState(msg, localHash, changingMatch, outgoing);
    }
    return false;
  }

  private async handleHello(
    msg: Extract<WireMessage, { type: 'hello' }>,
    localHash: string,
    outgoing: WireMessage[],
  ): Promise<void> {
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
  }

  private async handleDelta(
    msg: Extract<WireMessage, { type: 'delta' }>,
    localHash: string,
    outgoing: WireMessage[],
  ): Promise<void> {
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

    if (
      !Number.isSafeInteger(msg.seq) ||
      msg.seq < 1 ||
      (msg.seq <= this.maxRemoteDeltaSeq &&
        msg.prevHash !== localHash &&
        !canApplyCommutativeDelta(this.localState, msg))
    ) {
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
        this.maxRemoteDeltaSeq = Math.max(this.maxRemoteDeltaSeq, msg.seq);
        this.distinctRoleHandshakeCompleted = true;
        this.onStateChangeFn?.(nextState, nextHash, msg.op);
      } catch (err) {
        this.onErrorFn?.(err instanceof Error ? err : new Error(String(err)));
        outgoing.push(this.buildSyncRequest(localHash));
      }
      return;
    }

    if (canApplyCommutativeDelta(this.localState, msg)) {
      try {
        const nextState = await applyGameOp(this.localState, msg.op);
        const nextHash = await computeStateHash(nextState);
        this.localState = nextState;
        this.localHash = nextHash;
        this.maxRemoteDeltaSeq = Math.max(this.maxRemoteDeltaSeq, msg.seq);
        this.distinctRoleHandshakeCompleted = true;
        this.onStateChangeFn?.(nextState, nextHash, msg.op);
        outgoing.push(this.buildHeartbeat(nextHash));
      } catch (err) {
        this.onErrorFn?.(err instanceof Error ? err : new Error(String(err)));
        outgoing.push(this.buildSyncRequest(localHash));
      }
      return;
    }

    outgoing.push(this.buildSyncRequest(localHash));
  }

  private async handleSyncState(
    msg: Extract<WireMessage, { type: 'sync_state' }>,
    localHash: string,
    changingMatch: boolean,
    outgoing: WireMessage[],
  ): Promise<boolean> {
    const verified = await verifySyncStatePayload(this.localState.roomId, msg);
    if (verified.kind === 'invalid') {
      this.onErrorFn?.(verified.error);
      return false;
    }
    const verifiedHash = verified.stateHash;

    if (changingMatch && msg.matchId) {
      if (this.localState.status === 'finished' && this.requestId !== msg.matchId &&
          this.pendingResetId !== msg.matchId) return false;
      this.startMatch(msg.matchId, msg.state, verifiedHash);
      return true;
    }
    if (verifiedHash === localHash) {
      return true;
    }

    if (canAttemptCommutativeRpsMerge(this.localState, msg.state)) {
      const mergeResult = await tryCommutativeRpsMerge(this.localState, msg.state);
      if (mergeResult.kind === 'tampered') {
        this.onErrorFn?.(mergeResult.error);
        return false;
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
          return true;
        }
        if (mergedHash !== verifiedHash) {
          outgoing.push(this.buildSyncState(mergedHash));
          return true;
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
    return true;
  }
}
