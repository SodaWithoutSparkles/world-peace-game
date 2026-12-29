import { computeCommitHash, generateNonce } from '../game/crypto.ts';
import { createInitialGameState } from '../game/engine.ts';
import type { GameState, PlayerId, RpsMove } from '../game/types.ts';
import {
  botDelayMs,
  chooseBotAction,
  chooseBotRpsMove,
  enumerateLegalActions,
  type BotDifficulty,
} from '../bot/bot.ts';
import { SyncController } from '../net/sync.ts';
import { generateClientId } from '../net/syncHelpers.ts';
import type { TransportAdapter, TransportFactories, WireMessage } from '../net/types.ts';
import type { RoomSession } from './session.ts';

const BOT_PEER_ID = 'bot-peer';
const BOT_ROLE: PlayerId = 'P2';
const HANDSHAKE_TIMEOUT_MS = 2_000;
const HANDSHAKE_POLL_MS = 5;

export interface BotMatchOptions {
  difficulty: BotDifficulty;
  rng?: () => number;
  /** Override think delay (ms). Default: botDelayMs(difficulty, kind, rng). Tests pass () => 0. */
  delayMs?: (kind: 'rps' | 'action') => number;
}

export interface BotMatch {
  /** Pass to createRoomSession({ transportFactories: match.transportFactories, ... }). */
  transportFactories: TransportFactories;
  /** Call with the human session after createRoomSession() returned. Performs session.network.connect(), delivers the peer join, runs a bot<->human hello handshake, and arms the bot driver. */
  start(session: RoomSession): Promise<void>;
  /** Cancels all pending bot timers and disconnects the loopback. Safe to call multiple times. */
  stop(): void;
  /** Current bot-side authoritative state (inspection helper for tests/UI). */
  getBotState(): GameState;
  /** Current bot-side delta sequence number (inspection helper for tests/UI). */
  getBotSeq(): number;
}

interface DeliveryQueue {
  enqueue(task: () => void | Promise<void>): Promise<void>;
  idle(): Promise<void>;
}

function createDeliveryQueue(): DeliveryQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue(task) {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    idle() {
      return tail;
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isFreshInitialState(state: GameState): boolean {
  return (
    state.status === 'playing' &&
    state.round === 1 &&
    state.actionCount === 0 &&
    state.phase === 'rps_commit' &&
    state.history.length === 0 &&
    state.commits.P1 === null &&
    state.commits.P2 === null &&
    state.reveals.P1 === null &&
    state.reveals.P2 === null
  );
}

function createFakeMqttTransport(): TransportAdapter {
  return {
    kind: 'mqtt',
    send: async () => {},
    onMessage: () => {},
    onPeerJoin: () => {},
    onPeerLeave: () => {},
    onError: () => {},
    disconnect: async () => {},
  };
}

export async function createBotMatch(roomId: string, options: BotMatchOptions): Promise<BotMatch> {
  const difficulty = options.difficulty;
  const rng = options.rng;
  const delayFor = (kind: 'rps' | 'action'): number => {
    const raw = options.delayMs
      ? options.delayMs(kind)
      : botDelayMs(difficulty, kind, rng);
    return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  };

  let closed = false;
  let stopped = false;
  let started = false;

  // Loopback queues: one per direction so delivery order matches send order.
  const humanToBot = createDeliveryQueue();
  const botToHuman = createDeliveryQueue();

  // Human-side transport handlers (registered by NetworkManager.attachTransport).
  let humanMessageHandler: ((message: WireMessage, peerId: string) => void) | null = null;
  let humanPeerJoinHandler: ((peerId: string) => void) | null = null;
  let pendingPeerJoin = false;
  let peerJoined = false;
  const pendingToHuman: WireMessage[] = [];

  function flushToHuman(): void {
    if (closed || !peerJoined || !humanMessageHandler) return;
    while (pendingToHuman.length > 0) {
      const message = pendingToHuman.shift()!;
      humanMessageHandler(message, BOT_PEER_ID);
    }
  }

  function deliverToHuman(message: WireMessage): void {
    if (closed) return;
    pendingToHuman.push(message);
    flushToHuman();
  }

  function sendToHuman(message: WireMessage): Promise<void> {
    return botToHuman.enqueue(() => {
      if (closed) return;
      deliverToHuman(message);
    });
  }

  // Driver state.
  let pendingRps: { round: number; move: RpsMove; nonce: string } | null = null;
  let activeCommitKey: string | null = null;
  let activeRevealKey: string | null = null;
  let activeActionKey: string | null = null;
  let activeRematchKey: string | null = null;
  /** Action key of a bot turn with no legal action; the driver stays parked until state changes. */
  let deadEndActionKey: string | null = null;
  let rematchAttempts = 0;
  let driverEpoch = 0;
  let tickQueued = false;
  const failureCounts = new Map<string, number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  function clearTimers(): void {
    for (const handle of timers) clearTimeout(handle);
    timers.clear();
  }

  function resetDriverState(): void {
    driverEpoch += 1;
    clearTimers();
    tickQueued = false;
    pendingRps = null;
    activeCommitKey = null;
    activeRevealKey = null;
    activeActionKey = null;
    activeRematchKey = null;
    deadEndActionKey = null;
    rematchAttempts = 0;
    failureCounts.clear();
  }

  function shutdown(): void {
    if (closed) return;
    closed = true;
    stopped = true;
    driverEpoch += 1;
    clearTimers();
    tickQueued = false;
    pendingRps = null;
    activeCommitKey = null;
    activeRevealKey = null;
    activeActionKey = null;
    activeRematchKey = null;
    deadEndActionKey = null;
    pendingToHuman.length = 0;
  }

  function later(delay: number, fn: () => void): void {
    if (closed || stopped) return;
    const epoch = driverEpoch;
    const handle = setTimeout(() => {
      timers.delete(handle);
      if (closed || stopped || epoch !== driverEpoch) return;
      fn();
    }, Math.max(0, delay));
    timers.add(handle);
  }

  function canAttempt(key: string): boolean {
    return (failureCounts.get(key) ?? 0) < 2;
  }

  function recordFailure(key: string): void {
    failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1);
  }

  let botSync!: SyncController;

  function commitKey(state: GameState): string {
    return `commit:${state.round}:${state.history.length}`;
  }

  function revealKey(state: GameState): string {
    return `reveal:${state.round}:${state.history.length}`;
  }

  function actionKey(state: GameState): string {
    return `action:${state.round}:${state.actionCount}`;
  }

  function queueTick(): void {
    if (closed || stopped || tickQueued) return;
    tickQueued = true;
    later(0, () => {
      tickQueued = false;
      try {
        tick();
      } catch {
        // A failing chooser must not crash the host loop; state changes retry.
      }
    });
  }

  async function runCommit(
    key: string,
    epoch: number,
    round: number,
    move: RpsMove,
    nonce: string,
  ): Promise<void> {
    try {
      const commitHash = await computeCommitHash(roomId, round, BOT_ROLE, move, nonce);
      if (closed || stopped || epoch !== driverEpoch) return;
      const state = botSync.getState();
      if (
        state.status !== 'playing' ||
        state.phase !== 'rps_commit' ||
        state.round !== round ||
        state.commits[BOT_ROLE] !== null ||
        commitKey(state) !== key
      ) {
        if (activeCommitKey === key) activeCommitKey = null;
        return;
      }
      await botSync.submitLocalOp({
        type: 'rps_commit',
        playerId: BOT_ROLE,
        round,
        commitHash,
      });
      if (closed || stopped || epoch !== driverEpoch) return;
      if (activeCommitKey === key) activeCommitKey = null;
      // Attempt the reveal right away when both commits are already present.
      queueTick();
    } catch {
      if (activeCommitKey === key) activeCommitKey = null;
      recordFailure(key);
      if (!closed && !stopped) {
        const state = botSync.getState();
        if (
          pendingRps &&
          pendingRps.round === round &&
          state.commits[BOT_ROLE] === null
        ) {
          pendingRps = null;
        }
      }
    }
  }

  async function runReveal(
    key: string,
    epoch: number,
    round: number,
    move: RpsMove,
    nonce: string,
  ): Promise<void> {
    try {
      if (closed || stopped || epoch !== driverEpoch) return;
      const state = botSync.getState();
      if (
        state.status !== 'playing' ||
        state.phase !== 'rps_reveal' ||
        state.round !== round ||
        state.reveals[BOT_ROLE] !== null ||
        revealKey(state) !== key
      ) {
        if (activeRevealKey === key) activeRevealKey = null;
        return;
      }
      await botSync.submitLocalOp({
        type: 'rps_reveal',
        playerId: BOT_ROLE,
        round,
        move,
        nonce,
      });
    } catch {
      recordFailure(key);
    } finally {
      if (activeRevealKey === key) activeRevealKey = null;
    }
  }

  async function runAction(
    key: string,
    epoch: number,
    round: number,
    actionCount: number,
  ): Promise<void> {
    try {
      if (closed || stopped || epoch !== driverEpoch) return;
      const state = botSync.getState();
      if (
        state.status !== 'playing' ||
        state.phase !== 'action' ||
        state.pendingActionPlayer !== BOT_ROLE ||
        state.round !== round ||
        state.actionCount !== actionCount ||
        actionKey(state) !== key
      ) {
        if (activeActionKey === key) activeActionKey = null;
        return;
      }
      const action = chooseBotAction(state, BOT_ROLE, difficulty, rng);
      await botSync.submitLocalOp({ type: 'action', playerId: BOT_ROLE, action });
    } catch {
      const state = botSync.getState();
      if (
        state.phase === 'action' &&
        state.pendingActionPlayer === BOT_ROLE &&
        enumerateLegalActions(state, BOT_ROLE).length === 0
      ) {
        // Dead-end board: park this state instead of scheduling retries.
        deadEndActionKey = actionKey(state);
      } else {
        recordFailure(key);
      }
    } finally {
      if (activeActionKey === key) activeActionKey = null;
    }
  }

  async function runRematch(epoch: number): Promise<void> {
    try {
      if (closed || stopped || epoch !== driverEpoch) return;
      if (botSync.getRematchStatus() !== 'received') {
        activeRematchKey = null;
        return;
      }
      await botSync.respondToRematch('accept');
    } catch {
      // Status reverts to 'received'; the next change event can retry within the cap.
    } finally {
      if (activeRematchKey === 'rematch') activeRematchKey = null;
    }
  }

  function tick(): void {
    if (closed || stopped) return;
    const state = botSync.getState();

    if (
      pendingRps &&
      (state.round !== pendingRps.round ||
        state.phase === 'action' ||
        state.phase === 'finished')
    ) {
      pendingRps = null;
    }

    const rematchStatus = botSync.getRematchStatus();
    if (rematchStatus !== 'received' && activeRematchKey !== null) {
      activeRematchKey = null;
    }

    if (state.status === 'finished') {
      if (
        rematchStatus === 'received' &&
        activeRematchKey === null &&
        rematchAttempts < 2
      ) {
        activeRematchKey = 'rematch';
        rematchAttempts += 1;
        const epoch = driverEpoch;
        later(0, () => {
          void runRematch(epoch);
        });
      }
      return;
    }
    if (state.status !== 'playing') return;

    if (state.phase === 'rps_commit') {
      if (state.commits[BOT_ROLE] !== null) return;
      const key = commitKey(state);
      if (activeCommitKey === key) return;
      if (activeCommitKey !== null) activeCommitKey = null;
      if (!canAttempt(key)) return;
      let move: RpsMove;
      try {
        move = chooseBotRpsMove(state, BOT_ROLE, difficulty, rng);
      } catch {
        recordFailure(key);
        return;
      }
      const nonce = generateNonce(16);
      const round = state.round;
      pendingRps = { round, move, nonce };
      activeCommitKey = key;
      const epoch = driverEpoch;
      later(delayFor('rps'), () => {
        void runCommit(key, epoch, round, move, nonce);
      });
      return;
    }

    if (state.phase === 'rps_reveal') {
      if (state.reveals[BOT_ROLE] !== null) return;
      if (!pendingRps || pendingRps.round !== state.round) return;
      const key = revealKey(state);
      if (activeRevealKey === key) return;
      if (activeRevealKey !== null) activeRevealKey = null;
      if (!canAttempt(key)) return;
      const { round, move, nonce } = pendingRps;
      activeRevealKey = key;
      const epoch = driverEpoch;
      later(0, () => {
        void runReveal(key, epoch, round, move, nonce);
      });
      return;
    }

    if (state.phase === 'action') {
      if (state.pendingActionPlayer !== BOT_ROLE) return;
      const key = actionKey(state);
      if (deadEndActionKey === key) return;
      if (activeActionKey === key) return;
      if (activeActionKey !== null) activeActionKey = null;
      if (!canAttempt(key)) return;
      if (enumerateLegalActions(state, BOT_ROLE).length === 0) {
        deadEndActionKey = key;
        return;
      }
      const round = state.round;
      const actionCount = state.actionCount;
      activeActionKey = key;
      const epoch = driverEpoch;
      later(delayFor('action'), () => {
        void runAction(key, epoch, round, actionCount);
      });
    }
  }

  botSync = new SyncController({
    initialState: createInitialGameState(roomId),
    localRole: BOT_ROLE,
    localClientId: generateClientId(),
    strictPeerLock: false,
    sendMessage: (message) => sendToHuman(message),
    onStateChange: (nextState) => {
      if (closed || stopped) return;
      if (isFreshInitialState(nextState)) resetDriverState();
      queueTick();
    },
    onRematchChange: () => {
      if (closed || stopped) return;
      queueTick();
    },
    onError: () => {
      // Bot-side rule/network errors are non-fatal; the driver retries on changes.
    },
  });

  const adapter: TransportAdapter = {
    kind: 'webrtc',
    send: (message) => {
      if (closed) return Promise.reject(new Error('Bot match stopped'));
      return humanToBot.enqueue(async () => {
        if (closed || stopped) return;
        await botSync.handleIncomingMessage(
          message,
          undefined,
          () => !closed && !stopped,
        );
      });
    },
    onMessage: (handler) => {
      humanMessageHandler = handler;
      flushToHuman();
    },
    onPeerJoin: (handler) => {
      humanPeerJoinHandler = handler;
      if (pendingPeerJoin) {
        pendingPeerJoin = false;
        handler(BOT_PEER_ID);
      }
      flushToHuman();
    },
    onPeerLeave: () => {},
    onError: () => {},
    disconnect: async () => {
      shutdown();
    },
  };

  const mqttAdapter = createFakeMqttTransport();

  const transportFactories: TransportFactories = {
    createWebRtcTransport: () => adapter,
    createMqttTransport: () => mqttAdapter,
  };

  function emitPeerJoin(): void {
    peerJoined = true;
    if (humanPeerJoinHandler) {
      humanPeerJoinHandler(BOT_PEER_ID);
    } else {
      pendingPeerJoin = true;
    }
    flushToHuman();
  }

  async function start(session: RoomSession): Promise<void> {
    if (closed || started) return;
    started = true;
    await session.network.connect();
    if (closed) return;

    emitPeerJoin();

    const handshakeReady = (): boolean =>
      session.started &&
      session.greetedPeers.has(BOT_PEER_ID) &&
      !session.syncReconciling &&
      session.transportStatus === 'connected_webrtc';

    const deadline = Date.now() + HANDSHAKE_TIMEOUT_MS;
    let ready = false;
    while (!closed && Date.now() < deadline) {
      if (handshakeReady()) {
        ready = true;
        break;
      }
      await sleep(HANDSHAKE_POLL_MS);
    }
    if (closed) return;
    if (!ready && !handshakeReady()) {
      shutdown();
      throw new Error('Bot handshake timed out');
    }

    await Promise.all([humanToBot.idle(), botToHuman.idle()]);
    if (closed) return;
    queueTick();
  }

  return {
    transportFactories,
    start,
    stop: () => {
      shutdown();
    },
    getBotState: () => botSync.getState(),
    getBotSeq: () => botSync.getSeq(),
  };
}
