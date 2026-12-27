import type { GameHistoryEvent } from '../game/types.ts';
import type { Locale, Messages } from './types.ts';

export function formatHistoryEventWithMessages(
  locale: Locale,
  msg: Messages,
  event: GameHistoryEvent,
): string {
  const actorName = event.actor ? msg.playerNames[event.actor] : '';
  const objName = event.objectType ? msg.objects[event.objectType].name : '';
  const targetName =
    event.target === 'castle'
      ? msg.castleTargetLabel
      : event.target
        ? msg.objects[event.target].name
        : '';

  const movesSummary = event.moves
    ? `${msg.playerNames.P1} ${msg.rpsMoves[event.moves.P1]} / ${msg.playerNames.P2} ${msg.rpsMoves[event.moves.P2]}`
    : '';

  switch (event.kind) {
    case 'rps_tie':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：包剪揼平手${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：猜拳平局${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      return `Round ${event.round} · Tie${movesSummary ? ` (${movesSummary})` : ''}.`;

    case 'rps_win':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 勝出包剪揼${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 赢得猜拳${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      return `Round ${event.round} · ${actorName} won${movesSummary ? ` (${movesSummary})` : ''}.`;

    case 'rps_forfeit':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 放棄出拳。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 放弃出拳。`;
      }
      return `Round ${event.round} · ${actorName} gave up the round.`;

    case 'build_castle':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 在城堡上寫下一字。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 在城堡上写下一字。`;
      }
      return `Round ${event.round} · ${actorName} wrote a character.`;

    case 'place_object':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 畫上了「${objName}」。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 画上了「${objName}」。`;
      }
      return `Round ${event.round} · ${actorName} drew a ${objName.toLowerCase()}.`;

    case 'upgrade_object':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 強化了「${objName}」。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 强化了「${objName}」。`;
      }
      return `Round ${event.round} · ${actorName} upgraded a ${objName.toLowerCase()}.`;

    case 'attack': {
      const dmg = event.damage ?? 1;
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 使用「${objName}」攻擊「${targetName}」，造成 ${dmg} 點傷害！`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 使用「${objName}」攻击「${targetName}」，造成 ${dmg} 点伤害！`;
      }
      return `Round ${event.round} · ${actorName} hit the ${targetName.toLowerCase()} with a ${objName.toLowerCase()} for ${dmg} damage!`;
    }

    case 'match_win':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 擊破對方城堡，天下太平獲勝！`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 击破对方城堡，天下太平获胜！`;
      }
      return `Round ${event.round} · ${actorName} destroyed the rival castle and won!`;
  }
}
