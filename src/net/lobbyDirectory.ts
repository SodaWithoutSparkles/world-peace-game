import {
  LOBBY_HEARTBEAT_TTL_MS,
  LOBBY_MAX_AGE_MS,
  LOBBY_MAX_ROOMS,
  LOBBY_MAX_UPDATES_PER_WINDOW,
  LOBBY_RATE_WINDOW_MS,
  type DirectoryApplyResult,
  type LobbyEntry,
  type VerifiedLobbyPayload,
} from './lobbyTypes.ts';

interface RoomGuard {
  hostPub: string;
  maxSeq: number;
  createdAt: number;
  closed: boolean;
  lastSeenAt: number;
}

interface RateBucket {
  windowStart: number;
  count: number;
}

export class LobbyDirectory {
  private readonly entries = new Map<string, LobbyEntry>();
  private readonly guards = new Map<string, RoomGuard>();
  private readonly roomRates = new Map<string, RateBucket>();
  private readonly hostRates = new Map<string, RateBucket>();
  private readonly maxRooms: number;

  constructor(maxRooms = LOBBY_MAX_ROOMS) {
    this.maxRooms = maxRooms;
  }

  apply(result: VerifiedLobbyPayload, now = Date.now()): DirectoryApplyResult {
    this.prune(now);

    if (result.kind === 'invalid') {
      return { changed: false, accepted: false, reason: result.reason };
    }
    if (result.kind === 'clear') {
      return { changed: this.entries.delete(result.roomId), accepted: true };
    }

    const msg = result.message;
    if (
      this.isRateLimited(this.roomRates, msg.roomId, now) ||
      this.isRateLimited(this.hostRates, msg.hostPub, now)
    ) {
      return { changed: false, accepted: false, reason: 'rate_limited' };
    }

    const guard = this.guards.get(msg.roomId);
    if (guard) {
      if (guard.hostPub !== msg.hostPub) {
        return { changed: false, accepted: false, reason: 'host_mismatch' };
      }
      if (msg.seq <= guard.maxSeq) {
        return { changed: false, accepted: false, reason: 'replayed_seq' };
      }
      // A host may republish with a new creation time and a higher sequence.
      // A late heartbeat from the closed listing must never reopen it.
      if (msg.createdAt < guard.createdAt || (guard.closed && msg.createdAt === guard.createdAt)) {
        return { changed: false, accepted: false, reason: 'already_closed' };
      }
    }

    if (result.kind === 'closed') {
      this.guards.set(msg.roomId, {
        hostPub: msg.hostPub,
        maxSeq: msg.seq,
        createdAt: msg.createdAt,
        closed: true,
        lastSeenAt: now,
      });
      return { changed: this.entries.delete(msg.roomId), accepted: true };
    }

    if (msg.expiresAt <= now || now - msg.updatedAt > LOBBY_HEARTBEAT_TTL_MS) {
      return { changed: false, accepted: false, reason: 'expired' };
    }
    if (!this.entries.has(msg.roomId) && this.entries.size >= this.maxRooms) {
      return { changed: false, accepted: false, reason: 'directory_full' };
    }

    const openMsg = result.message;
    this.guards.set(openMsg.roomId, {
      hostPub: openMsg.hostPub,
      maxSeq: openMsg.seq,
      createdAt: openMsg.createdAt,
      closed: false,
      lastSeenAt: now,
    });
    this.entries.set(openMsg.roomId, {
      roomId: openMsg.roomId,
      roomSecret: openMsg.roomSecret,
      code: openMsg.code,
      locale: openMsg.locale,
      hostPub: openMsg.hostPub,
      seq: openMsg.seq,
      createdAt: openMsg.createdAt,
      updatedAt: openMsg.updatedAt,
      expiresAt: openMsg.expiresAt,
    });
    return { changed: true, accepted: true };
  }

  prune(now = Date.now()): boolean {
    let changed = false;
    for (const [roomId, entry] of this.entries) {
      if (now >= entry.expiresAt || now - entry.updatedAt > LOBBY_HEARTBEAT_TTL_MS) {
        this.entries.delete(roomId);
        changed = true;
      }
    }
    for (const [roomId, guard] of this.guards) {
      if (now - guard.lastSeenAt > LOBBY_MAX_AGE_MS && !this.entries.has(roomId)) {
        this.guards.delete(roomId);
      }
    }
    for (const [key, bucket] of this.roomRates) {
      if (now - bucket.windowStart > LOBBY_RATE_WINDOW_MS) {
        this.roomRates.delete(key);
      }
    }
    for (const [key, bucket] of this.hostRates) {
      if (now - bucket.windowStart > LOBBY_RATE_WINDOW_MS) {
        this.hostRates.delete(key);
      }
    }
    return changed;
  }

  list(now = Date.now()): LobbyEntry[] {
    this.prune(now);
    return [...this.entries.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  clear(): void {
    this.entries.clear();
    this.guards.clear();
    this.roomRates.clear();
    this.hostRates.clear();
  }

  private isRateLimited(map: Map<string, RateBucket>, key: string, now: number): boolean {
    const existing = map.get(key);
    if (!existing || now - existing.windowStart > LOBBY_RATE_WINDOW_MS) {
      map.set(key, { windowStart: now, count: 1 });
      return false;
    }
    if (existing.count >= LOBBY_MAX_UPDATES_PER_WINDOW) {
      return true;
    }
    existing.count += 1;
    return false;
  }
}
