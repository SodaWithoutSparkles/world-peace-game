import { cloneGameState, isObjectType, isPlayerId } from './guards.ts';
import {
  CastleAlreadyCompleteError,
  CastleIncompleteError,
  GameRuleError,
  MAX_OBJECTS_PER_PLAYER,
  type BattleObject,
  type CastleState,
  type GameState,
  type ObjectType,
  type PlayerAction,
  type PlayerId,
  type PlayerState,
} from './types.ts';

function applyCastleDamage(castle: CastleState, damage: number): void {
  if (castle.charsBuilt === 0) {
    castle.hp = 0;
    castle.destroyed = true;
    return;
  }
  castle.hp = Math.max(0, castle.hp - damage);
  if (castle.hp === 0) {
    castle.destroyed = true;
  }
}

function resolveAttack(
  player: PlayerState,
  opponent: PlayerState,
  action: Extract<PlayerAction, { type: 'attack' }>,
): { objectType: 'gun' | 'bomb'; target: ObjectType | 'castle'; damage: number } {
  const attacker = player.objects.find((obj) => obj.id === action.attackerObjectId);
  if (!attacker) {
    throw new GameRuleError('Attacker object not found', 'OBJECT_NOT_FOUND');
  }
  if (attacker.type !== 'gun' && attacker.type !== 'bomb') {
    throw new GameRuleError('Only gun or bomb can attack', 'INVALID_ATTACKER');
  }

  const damage = attacker.type === 'gun' ? attacker.level : attacker.level + 1;
  const activeDefenses = opponent.objects.filter(
    (obj) => (obj.type === 'wall' || obj.type === 'shield') && obj.hp !== null && obj.hp > 0,
  );

  let historyTarget: ObjectType | 'castle' = 'castle';

  if (activeDefenses.length > 0) {
    let primaryTarget: BattleObject | undefined;
    if (action.targetObjectId !== undefined) {
      primaryTarget = activeDefenses.find((obj) => obj.id === action.targetObjectId);
      if (!primaryTarget) {
        throw new GameRuleError(
          'Must target an active opponent defense while defenses exist',
          'INVALID_TARGET',
        );
      }
    } else {
      primaryTarget = activeDefenses[0];
    }

    historyTarget = primaryTarget.type;

    if (attacker.type === 'gun') {
      const updatedHp = (primaryTarget.hp ?? 0) - damage;
      primaryTarget.hp = updatedHp;
      if (updatedHp <= 0) {
        opponent.objects = opponent.objects.filter((obj) => obj.id !== primaryTarget.id);
      }
    } else {
      let remaining = damage;
      const orderedTargets = [
        primaryTarget,
        ...activeDefenses.filter((obj) => obj.id !== primaryTarget.id),
      ];
      for (let i = 0; i < orderedTargets.length; i += 1) {
        if (remaining <= 0) {
          break;
        }
        const def = orderedTargets[i];
        const currentHp = def.hp ?? 0;
        const dealt = Math.min(currentHp, remaining);
        def.hp = currentHp - dealt;
        remaining -= dealt;
        if (def.hp <= 0) {
          opponent.objects = opponent.objects.filter((obj) => obj.id !== def.id);
        }
      }
      if (remaining > 0) {
        applyCastleDamage(opponent.castle, remaining);
      }
    }
  } else {
    if (action.targetObjectId !== undefined && action.targetObjectId !== 'castle') {
      throw new GameRuleError('Invalid attack target when no defenses exist', 'INVALID_TARGET');
    }
    historyTarget = 'castle';
    applyCastleDamage(opponent.castle, damage);
  }

  if (attacker.type === 'bomb') {
    player.objects = player.objects.filter((obj) => obj.id !== attacker.id);
  }

  return { objectType: attacker.type, target: historyTarget, damage };
}

export function applyPlayerAction(
  state: GameState,
  playerId: PlayerId,
  action: PlayerAction,
): GameState {
  if (state.status === 'finished' || state.phase !== 'action') {
    throw new GameRuleError('Cannot apply player action outside action phase', 'INVALID_PHASE');
  }
  if (!isPlayerId(playerId)) {
    throw new GameRuleError('Invalid playerId', 'INVALID_PLAYER');
  }
  if (state.pendingActionPlayer !== playerId) {
    throw new GameRuleError(`It is ${state.pendingActionPlayer}'s action turn, not ${playerId}`, 'OUT_OF_TURN');
  }

  const next = cloneGameState(state);
  const player = next.players[playerId];
  const opponentId: PlayerId = playerId === 'P1' ? 'P2' : 'P1';
  const opponent = next.players[opponentId];

  if (player.castle.charsBuilt < 4) {
    if (action.type !== 'build_castle') {
      throw new CastleIncompleteError();
    }
    player.castle.charsBuilt = (player.castle.charsBuilt + 1) as 0 | 1 | 2 | 3 | 4;
    player.castle.hp += 1;
    next.history.push({
      round: next.round,
      kind: 'build_castle',
      actor: playerId,
    });
  } else {
    if (action.type === 'build_castle') {
      throw new CastleAlreadyCompleteError();
    }

    if (action.type === 'place_object') {
      if (!isObjectType(action.objectType)) {
        throw new GameRuleError('Invalid objectType', 'INVALID_OBJECT_TYPE');
      }
      if (!Number.isInteger(action.slot) || action.slot < 0 || action.slot >= MAX_OBJECTS_PER_PLAYER) {
        throw new GameRuleError(`Slot must be an integer in 0..${MAX_OBJECTS_PER_PLAYER - 1}`, 'INVALID_SLOT');
      }
      if (typeof action.seed !== 'number' || !Number.isFinite(action.seed)) {
        throw new GameRuleError('Seed must be a finite number', 'INVALID_SEED');
      }
      if (player.objects.length >= MAX_OBJECTS_PER_PLAYER) {
        throw new GameRuleError('Maximum active objects reached', 'MAX_OBJECTS_REACHED');
      }
      if (player.objects.some((obj) => obj.slot === action.slot)) {
        throw new GameRuleError(`Slot ${action.slot} is already occupied`, 'SLOT_OCCUPIED');
      }

      const id = 'obj-r' + next.round + '-' + playerId + '-s' + action.slot;
      const isDefensive = action.objectType === 'wall' || action.objectType === 'shield';
      player.objects.push({
        id,
        slot: action.slot,
        seed: action.seed,
        type: action.objectType,
        level: 1,
        hp: isDefensive ? 2 : null,
        maxHp: isDefensive ? 2 : null,
      });
      next.history.push({
        round: next.round,
        kind: 'place_object',
        actor: playerId,
        objectType: action.objectType,
      });
    } else if (action.type === 'upgrade_object') {
      const targetObj = player.objects.find((obj) => obj.id === action.objectId);
      if (!targetObj) {
        throw new GameRuleError('Object not found for upgrade', 'OBJECT_NOT_FOUND');
      }
      if (targetObj.level >= 3) {
        throw new GameRuleError('Object is already at maximum level 3', 'MAX_LEVEL_REACHED');
      }
      const nextLevel = (targetObj.level + 1) as 1 | 2 | 3;
      targetObj.level = nextLevel;
      if (targetObj.type === 'wall') {
        targetObj.maxHp = nextLevel + 1;
        targetObj.hp = (targetObj.hp ?? 0) + 1;
      } else if (targetObj.type === 'shield') {
        targetObj.maxHp = nextLevel * 2;
        targetObj.hp = (targetObj.hp ?? 0) + 2;
      }
      next.history.push({
        round: next.round,
        kind: 'upgrade_object',
        actor: playerId,
        objectType: targetObj.type,
      });
    } else if (action.type === 'attack') {
      const result = resolveAttack(player, opponent, action);
      next.history.push({
        round: next.round,
        kind: 'attack',
        actor: playerId,
        objectType: result.objectType,
        target: result.target,
        damage: result.damage,
      });
    } else {
      throw new GameRuleError('Unknown player action', 'INVALID_ACTION');
    }
  }

  next.actionCount += 1;

  if (opponent.castle.destroyed) {
    next.status = 'finished';
    next.phase = 'finished';
    next.winner = playerId;
    next.pendingActionPlayer = null;
    next.history.push({
      round: next.round,
      kind: 'match_win',
      actor: playerId,
    });
  } else {
    next.round += 1;
    next.phase = 'rps_commit';
    next.pendingActionPlayer = null;
    next.commits = { P1: null, P2: null };
    next.reveals = { P1: null, P2: null };
  }

  return next;
}
