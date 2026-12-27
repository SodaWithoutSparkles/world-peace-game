export type PlayerId = 'P1' | 'P2';

export type RpsMove = 'rock' | 'paper' | 'scissors';

export type ObjectType = 'gun' | 'shield' | 'wall' | 'bomb';

export const CASTLE_CHARS = ['天', '下', '太', '平'] as const;

export const MAX_OBJECTS_PER_PLAYER = 6;

export type GamePhase = 'rps_commit' | 'rps_reveal' | 'action' | 'finished';

export type GameStatus = 'playing' | 'finished';

export interface BattleObject {
  id: string;
  slot: number;
  seed: number;
  type: ObjectType;
  level: 1 | 2 | 3;
  hp: number | null;
  maxHp: number | null;
}

export interface CastleState {
  charsBuilt: 0 | 1 | 2 | 3 | 4;
  hp: number;
  destroyed: boolean;
}

export interface PlayerState {
  castle: CastleState;
  objects: BattleObject[];
}

export type GameHistoryEventKind =
  | 'rps_tie'
  | 'rps_win'
  | 'rps_forfeit'
  | 'build_castle'
  | 'place_object'
  | 'upgrade_object'
  | 'attack'
  | 'match_win';

export interface GameHistoryEvent {
  round: number;
  kind: GameHistoryEventKind;
  actor?: PlayerId;
  objectType?: ObjectType;
  target?: ObjectType | 'castle';
  damage?: number;
  moves?: Record<PlayerId, RpsMove>;
}

export interface RpsRevealEntry {
  move: RpsMove;
  nonce: string;
}

export interface GameState {
  roomId: string;
  round: number;
  actionCount: number;
  phase: GamePhase;
  status: GameStatus;
  winner: PlayerId | null;
  pendingActionPlayer: PlayerId | null;
  commits: Record<PlayerId, string | null>;
  reveals: Record<PlayerId, RpsRevealEntry | null>;
  players: Record<PlayerId, PlayerState>;
  history: GameHistoryEvent[];
}

export type PlayerAction =
  | { type: 'build_castle' }
  | { type: 'place_object'; objectType: ObjectType; slot: number; seed: number }
  | { type: 'upgrade_object'; objectId: string }
  | { type: 'attack'; attackerObjectId: string; targetObjectId?: string };

export type GameOp =
  | { type: 'rps_commit'; playerId: PlayerId; round: number; commitHash: string }
  | { type: 'rps_reveal'; playerId: PlayerId; round: number; move: RpsMove; nonce: string }
  | { type: 'rps_forfeit'; playerId: PlayerId; round: number }
  | { type: 'action'; playerId: PlayerId; action: PlayerAction };

export class GameRuleError extends Error {
  readonly code: string;

  constructor(message: string, code = 'GAME_RULE_ERROR') {
    super(message);
    this.name = 'GameRuleError';
    this.code = code;
  }
}

export class CommitTamperError extends GameRuleError {
  constructor(message = 'RPS reveal does not match committed hash') {
    super(message, 'COMMIT_TAMPER');
    this.name = 'CommitTamperError';
  }
}

export class CastleIncompleteError extends GameRuleError {
  constructor(message = 'Castle must be completed (4 characters) before placing, upgrading, or attacking with objects') {
    super(message, 'CASTLE_INCOMPLETE');
    this.name = 'CastleIncompleteError';
  }
}

export class CastleAlreadyCompleteError extends GameRuleError {
  constructor(message = 'Castle is already complete (4 characters)') {
    super(message, 'CASTLE_ALREADY_COMPLETE');
    this.name = 'CastleAlreadyCompleteError';
  }
}
