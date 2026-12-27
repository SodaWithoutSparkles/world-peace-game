import type {
  GameHistoryEvent,
  ObjectType,
  PlayerId,
  RpsMove,
} from '../svg/sprites.ts';

export type Locale = 'zh-hant' | 'zh-hans' | 'en';

export const SUPPORTED_LOCALES = ['zh-hant', 'zh-hans', 'en'] as const;
export const DEFAULT_LOCALE: Locale = 'zh-hant';
export const LOCALE_STORAGE_KEY = 'wp_locale';

export type TransportStatus =
  | 'connecting_webrtc'
  | 'connected_webrtc'
  | 'falling_back_mqtt'
  | 'connected_mqtt'
  | 'disconnected'
  | 'error';

export type RuleErrorCode =
  | 'CommitTamperError'
  | 'CastleIncompleteError'
  | 'CastleAlreadyCompleteError'
  | 'GameRuleError'
  | 'InvalidInviteError'
  | 'NetworkError';

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface ObjectCopy {
  name: string;
  shortDesc: string;
}

export interface Messages {
  locale: Locale;
  localeLabel: string;
  appTitle: string;
  appSubtitle: string;
  languageLabel: string;
  rulesHeading: string;
  rulesSummary: string;
  castleRuleHint: string;
  castleCompleteHint: string;
  castleCharsLabel: string;
  castleHpLabel: string;
  castleDestroyedLabel: string;
  youBadge: string;
  opponentBadge: string;
  playerNames: Record<PlayerId, string>;
  roomHeading: string;
  createRoom: string;
  joinRoom: string;
  roomIdLabel: string;
  copyInvite: string;
  copiedInvite: string;
  inviteQrHint: string;
  waitingPeer: string;
  switchToMqtt: string;
  wobbleLabel: string;
  redrawSeed: string;
  roundLabel: string;
  actionCountLabel: string;
  phaseLabels: {
    rps_commit: string;
    rps_reveal: string;
    action: string;
    finished: string;
  };
  rpsHeading: string;
  rpsMoves: Record<RpsMove, string>;
  rpsPickPrompt: string;
  rpsCommittedWaiting: string;
  rpsRevealingPrompt: string;
  rpsOpponentCommitted: string;
  actionHeading: string;
  yourTurnPrompt: string;
  opponentTurnPrompt: string;
  buildCastleBtn: string;
  placeObjectBtn: string;
  upgradeObjectBtn: string;
  attackBtn: string;
  slotLabel: string;
  targetLabel: string;
  castleTargetLabel: string;
  levelLabel: string;
  hpLabel: string;
  objects: Record<ObjectType, ObjectCopy>;
  networkHeading: string;
  networkStatuses: Record<TransportStatus, string>;
  syncOkLabel: string;
  syncReconcilingLabel: string;
  battleLogHeading: string;
  emptyLog: string;
  victoryBanner: string;
  defeatBanner: string;
  playAgainHint: string;
  errors: Record<RuleErrorCode, string>;
}

const LOCALE_LABELS: Record<Locale, string> = {
  'zh-hant': '繁體中文',
  'zh-hans': '简体中文',
  en: 'English',
};

const ZH_HANT: Messages = {
  locale: 'zh-hant',
  localeLabel: '繁體中文',
  appTitle: '天下太平',
  appSubtitle: '經典紙筆對戰 · 原子筆草稿',
  languageLabel: '介面語言',
  rulesHeading: '紙筆規則',
  rulesSummary: '先以公平雜湊包剪揼分勝負，每贏一局畫一字（天→下→太→平）。四字齊備後方可添置武器與防禦，擊毀對方城堡即勝！',
  castleRuleHint: '城堡尚未寫滿「天、下、太、平」四字，贏局只能先築城一字。',
  castleCompleteHint: '城堡已成！勝出回合可放置物件、升級設施或發動攻擊。',
  castleCharsLabel: '城堡進度',
  castleHpLabel: '城防值',
  castleDestroyedLabel: '已摧毀',
  youBadge: '你',
  opponentBadge: '對手',
  playerNames: {
    P1: '藍筆 (P1)',
    P2: '紅筆 (P2)',
  },
  roomHeading: '房間邀請',
  createRoom: '建立新房間',
  joinRoom: '加入房間',
  roomIdLabel: '房號',
  copyInvite: '複製邀請連結',
  copiedInvite: '已複製連結！',
  inviteQrHint: '掃描 QR 碼或開啟邀請連結即可加入同一張方格紙。',
  waitingPeer: '等待對手連線中…',
  switchToMqtt: '切換至 MQTT 備援',
  wobbleLabel: '手震筆觸',
  redrawSeed: '重抽筆跡',
  roundLabel: '第 {round} 回合',
  actionCountLabel: '已執行動作：{count}',
  phaseLabels: {
    rps_commit: '包剪揼出拳階段（加密承諾）',
    rps_reveal: '包剪揼開牌階段（驗證揭示）',
    action: '勝方行動階段',
    finished: '對局結束',
  },
  rpsHeading: '公平包剪揼 (SHA-256)',
  rpsMoves: {
    rock: '揼（石頭）',
    paper: '包（布）',
    scissors: '剪（剪刀）',
  },
  rpsPickPrompt: '請選擇你要出的拳種：',
  rpsCommittedWaiting: '已鎖定加密出拳，等待對手完成承諾…',
  rpsRevealingPrompt: '雙方已承諾，正在驗證並揭示出拳…',
  rpsOpponentCommitted: '對手已鎖定出拳。',
  actionHeading: '勝方回合行動',
  yourTurnPrompt: '你贏了本回合包剪揼！請在方格紙上採取行動。',
  opponentTurnPrompt: '對手贏得本回合，正在決定行動…',
  buildCastleBtn: '寫下一字築城（天→下→太→平）',
  placeObjectBtn: '放置物件',
  upgradeObjectBtn: '升級物件',
  attackBtn: '發動攻擊',
  slotLabel: '欄位 #{slot}',
  targetLabel: '攻擊目標',
  castleTargetLabel: '對方城堡',
  levelLabel: '等級 Lv.{level}',
  hpLabel: '耐久 {hp}/{maxHp}',
  objects: {
    gun: {
      name: '大砲',
      shortDesc: '可重複開火（Lv.1~3 傷害 1/2/3）',
    },
    shield: {
      name: '盾牌',
      shortDesc: '護衛城堡（耐久 2/4/6，需先擊破）',
    },
    wall: {
      name: '城牆',
      shortDesc: '磚石掩體（耐久 2/3/4，抵擋砲火）',
    },
    bomb: {
      name: '炸彈',
      shortDesc: '單次爆破（傷害 2/3/4，溢出穿透）',
    },
  },
  networkHeading: 'P2P 連線狀態',
  networkStatuses: {
    connecting_webrtc: '正在嘗試 WebRTC 直連…',
    connected_webrtc: 'WebRTC 點對點已連線',
    falling_back_mqtt: 'WebRTC 逾時，正切換至加密 MQTT…',
    connected_mqtt: '已透過加密 MQTT (WSS) 連線',
    disconnected: '尚未連線',
    error: '連線發生錯誤',
  },
  syncOkLabel: '狀態雜湊一致',
  syncReconcilingLabel: '偵測到差異，正在協調同步…',
  battleLogHeading: '紙本戰報紀錄',
  emptyLog: '對戰尚未留下筆跡。',
  victoryBanner: '天下太平！你贏得了這場紙筆對戰！',
  defeatBanner: '城堡陷落，對手取得勝利！',
  playAgainHint: '可建立新房間再戰一局。',
  errors: {
    CommitTamperError: '開牌驗證失敗：出拳內容與 SHA-256 承諾不符。',
    CastleIncompleteError: '必須先寫完「天→下→太→平」四字城堡，才可放置或使用物件。',
    CastleAlreadyCompleteError: '你的城堡已完成四字，無法再執行築城。',
    GameRuleError: '目前階段或輪次不允許此操作。',
    InvalidInviteError: '邀請連結格式無效或缺少房間密鑰。',
    NetworkError: '傳輸層發生異常，請嘗試重連或切換 MQTT。',
  },
};

const ZH_HANS: Messages = {
  locale: 'zh-hans',
  localeLabel: '简体中文',
  appTitle: '天下太平',
  appSubtitle: '经典纸笔对战 · 圆珠笔草稿',
  languageLabel: '界面语言',
  rulesHeading: '纸笔规则',
  rulesSummary: '先以公平哈希石头剪刀布分胜负，每赢一局写一字（天→下→太→平）。四字齐备后方可放置武器与防御，击毁对方城堡即胜！',
  castleRuleHint: '城堡尚未写满「天、下、太、平」四字，赢局只能先筑城一字。',
  castleCompleteHint: '城堡已成！胜出回合可放置物件、升级设施或发动攻击。',
  castleCharsLabel: '城堡进度',
  castleHpLabel: '城防值',
  castleDestroyedLabel: '已摧毁',
  youBadge: '你',
  opponentBadge: '对手',
  playerNames: {
    P1: '蓝笔 (P1)',
    P2: '红笔 (P2)',
  },
  roomHeading: '房间邀请',
  createRoom: '创建新房间',
  joinRoom: '加入房间',
  roomIdLabel: '房号',
  copyInvite: '复制邀请链接',
  copiedInvite: '已复制链接！',
  inviteQrHint: '扫描二维码或打开邀请链接即可加入同一张方格纸。',
  waitingPeer: '等待对手连接中…',
  switchToMqtt: '切换至 MQTT 备用',
  wobbleLabel: '手抖笔触',
  redrawSeed: '重抽笔迹',
  roundLabel: '第 {round} 回合',
  actionCountLabel: '已执行动作：{count}',
  phaseLabels: {
    rps_commit: '猜拳出招阶段（加密承诺）',
    rps_reveal: '猜拳亮牌阶段（校验揭示）',
    action: '胜方行动阶段',
    finished: '对局结束',
  },
  rpsHeading: '公平猜拳 (SHA-256)',
  rpsMoves: {
    rock: '石头',
    paper: '布',
    scissors: '剪刀',
  },
  rpsPickPrompt: '请选择你要出的招式：',
  rpsCommittedWaiting: '已锁定加密出招，等待对手完成承诺…',
  rpsRevealingPrompt: '双方已承诺，正在校验并揭示出招…',
  rpsOpponentCommitted: '对手已锁定出招。',
  actionHeading: '胜方回合行动',
  yourTurnPrompt: '你赢了本回合猜拳！请在方格纸上采取行动。',
  opponentTurnPrompt: '对手赢得本回合，正在决定行动…',
  buildCastleBtn: '写下一字筑城（天→下→太→平）',
  placeObjectBtn: '放置物件',
  upgradeObjectBtn: '升级物件',
  attackBtn: '发动攻击',
  slotLabel: '槽位 #{slot}',
  targetLabel: '攻击目标',
  castleTargetLabel: '对方城堡',
  levelLabel: '等级 Lv.{level}',
  hpLabel: '耐久 {hp}/{maxHp}',
  objects: {
    gun: {
      name: '火炮',
      shortDesc: '可重复开火（Lv.1~3 伤害 1/2/3）',
    },
    shield: {
      name: '盾牌',
      shortDesc: '护卫城堡（耐久 2/4/6，需先击破）',
    },
    wall: {
      name: '城墙',
      shortDesc: '砖石掩体（耐久 2/3/4，抵挡炮火）',
    },
    bomb: {
      name: '炸弹',
      shortDesc: '单次爆破（伤害 2/3/4，溢出穿透）',
    },
  },
  networkHeading: 'P2P 连接状态',
  networkStatuses: {
    connecting_webrtc: '正在尝试 WebRTC 直连…',
    connected_webrtc: 'WebRTC 点对点已连接',
    falling_back_mqtt: 'WebRTC 超时，正切换至加密 MQTT…',
    connected_mqtt: '已通过加密 MQTT (WSS) 连接',
    disconnected: '尚未连接',
    error: '连接发生错误',
  },
  syncOkLabel: '状态哈希一致',
  syncReconcilingLabel: '检测到差异，正在协调同步…',
  battleLogHeading: '纸本战报记录',
  emptyLog: '对战尚未留下笔迹。',
  victoryBanner: '天下太平！你赢得了这场纸笔对战！',
  defeatBanner: '城堡陷落，对手取得胜利！',
  playAgainHint: '可创建新房间再战一局。',
  errors: {
    CommitTamperError: '亮牌校验失败：出招内容与 SHA-256 承诺不符。',
    CastleIncompleteError: '必须先写完「天→下→太→平」四字城堡，才可放置或使用物件。',
    CastleAlreadyCompleteError: '你的城堡已完成四字，无法再执行筑城。',
    GameRuleError: '当前阶段或轮次不允许此操作。',
    InvalidInviteError: '邀请链接格式无效或缺少房间密钥。',
    NetworkError: '传输层发生异常，请尝试重连或切换 MQTT。',
  },
};

const EN: Messages = {
  locale: 'en',
  localeLabel: 'English',
  appTitle: 'World Peace',
  appSubtitle: 'Classic Pen-and-Paper Duel · Graph Notebook',
  languageLabel: 'UI Language',
  rulesHeading: 'Notebook Rules',
  rulesSummary: 'Win fair SHA-256 rock-paper-scissors rounds to draw your castle one character at a time (天→下→太→平). Once all 4 characters stand, place defenses and weapons to destroy the rival castle!',
  castleRuleHint: 'Complete all 4 castle characters (天→下→太→平) before placing, upgrading, or attacking with objects.',
  castleCompleteHint: 'Castle complete! Spend round wins to place objects, upgrade them, or attack.',
  castleCharsLabel: 'Castle Progress',
  castleHpLabel: 'Castle HP',
  castleDestroyedLabel: 'Destroyed',
  youBadge: 'You',
  opponentBadge: 'Rival',
  playerNames: {
    P1: 'Blue Pen (P1)',
    P2: 'Red Pen (P2)',
  },
  roomHeading: 'Room Invite',
  createRoom: 'New Room',
  joinRoom: 'Join Room',
  roomIdLabel: 'Room ID',
  copyInvite: 'Copy Invite Link',
  copiedInvite: 'Invite Copied!',
  inviteQrHint: 'Scan the QR code or open the invite link to share this graph sheet.',
  waitingPeer: 'Waiting for opponent to join…',
  switchToMqtt: 'Switch to MQTT Fallback',
  wobbleLabel: 'Pen Wobble',
  redrawSeed: 'Redraw Ink',
  roundLabel: 'Round {round}',
  actionCountLabel: 'Actions taken: {count}',
  phaseLabels: {
    rps_commit: 'RPS Commit Phase (Sealed)',
    rps_reveal: 'RPS Reveal Phase (Verifying)',
    action: 'Winner Action Phase',
    finished: 'Match Finished',
  },
  rpsHeading: 'Fair Rock-Paper-Scissors (SHA-256)',
  rpsMoves: {
    rock: 'Rock',
    paper: 'Paper',
    scissors: 'Scissors',
  },
  rpsPickPrompt: 'Choose your sealed move:',
  rpsCommittedWaiting: 'Move sealed. Waiting for opponent commitment…',
  rpsRevealingPrompt: 'Both moves committed. Verifying reveals…',
  rpsOpponentCommitted: 'Opponent has sealed a move.',
  actionHeading: 'Winner Action',
  yourTurnPrompt: 'You won the round! Pick your pen-and-paper action.',
  opponentTurnPrompt: 'Opponent won the round and is choosing an action…',
  buildCastleBtn: 'Draw Next Castle Character (天→下→太→平)',
  placeObjectBtn: 'Place Object',
  upgradeObjectBtn: 'Upgrade Object',
  attackBtn: 'Launch Attack',
  slotLabel: 'Slot #{slot}',
  targetLabel: 'Target',
  castleTargetLabel: 'Rival Castle',
  levelLabel: 'Lv.{level}',
  hpLabel: 'HP {hp}/{maxHp}',
  objects: {
    gun: {
      name: 'Cannon',
      shortDesc: 'Reusable attacker (1/2/3 dmg at Lv.1–3)',
    },
    shield: {
      name: 'Shield',
      shortDesc: 'Guards castle (2/4/6 HP, blocks direct hits)',
    },
    wall: {
      name: 'Brick Wall',
      shortDesc: 'Fortification (2/3/4 HP, absorbs fire)',
    },
    bomb: {
      name: 'Bomb',
      shortDesc: 'Single-use blast (2/3/4 dmg, carries over)',
    },
  },
  networkHeading: 'P2P Transport',
  networkStatuses: {
    connecting_webrtc: 'Connecting via WebRTC…',
    connected_webrtc: 'Connected via WebRTC P2P',
    falling_back_mqtt: 'WebRTC timed out; switching to encrypted MQTT…',
    connected_mqtt: 'Connected via Encrypted MQTT (WSS)',
    disconnected: 'Disconnected',
    error: 'Connection Error',
  },
  syncOkLabel: 'State hash in sync',
  syncReconcilingLabel: 'Hash mismatch detected; reconciling…',
  battleLogHeading: 'Notebook Battle Log',
  emptyLog: 'No ink marks recorded yet.',
  victoryBanner: 'World Peace achieved! You won the match!',
  defeatBanner: 'Your castle fell. Opponent wins the match!',
  playAgainHint: 'Create a new room to play another round.',
  errors: {
    CommitTamperError: 'Reveal failed verification: move or nonce does not match SHA-256 commit.',
    CastleIncompleteError: 'Finish building all 4 castle characters (天→下→太→平) first.',
    CastleAlreadyCompleteError: 'Your castle is already complete.',
    GameRuleError: 'That action is not allowed in the current turn or phase.',
    InvalidInviteError: 'Invalid invite link or missing room secret.',
    NetworkError: 'Network transport error; retry or switch to MQTT.',
  },
};

const DICTIONARIES: Record<Locale, Messages> = {
  'zh-hant': ZH_HANT,
  'zh-hans': ZH_HANS,
  en: EN,
};

export function isLocale(value: unknown): value is Locale {
  return value === 'zh-hant' || value === 'zh-hans' || value === 'en';
}

export function getLocaleLabel(locale: Locale): string {
  return LOCALE_LABELS[locale] ?? LOCALE_LABELS[DEFAULT_LOCALE];
}

export function getMessages(locale: Locale): Messages {
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
}

export function loadStoredLocale(storage?: StorageLike | null): Locale {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis as { localStorage?: StorageLike }).localStorage ?? null
        : null;
  if (!target) return DEFAULT_LOCALE;
  try {
    const raw = target.getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function saveStoredLocale(locale: Locale, storage?: StorageLike | null): void {
  const target =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? (globalThis as { localStorage?: StorageLike }).localStorage ?? null
        : null;
  if (!target) return;
  try {
    target.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function formatHistoryEvent(locale: Locale, event: GameHistoryEvent): string {
  const msg = getMessages(locale);
  const actorName = event.actor ? msg.playerNames[event.actor] : '';
  const objName = event.objectType ? msg.objects[event.objectType].name : '';
  const targetName =
    event.target === 'castle'
      ? msg.castleTargetLabel
      : event.target
        ? msg.objects[event.target].name
        : '';

  const movesSummary = event.moves
    ? `${msg.playerNames.P1}: ${msg.rpsMoves[event.moves.P1]} / ${msg.playerNames.P2}: ${msg.rpsMoves[event.moves.P2]}`
    : '';

  switch (event.kind) {
    case 'rps_tie':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：包剪揼平手${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：猜拳平局${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      return `Round ${event.round}: RPS tie${movesSummary ? ` (${movesSummary})` : ''}.`;

    case 'rps_win':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 勝出包剪揼${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 赢得猜拳${movesSummary ? `（${movesSummary}）` : ''}。`;
      }
      return `Round ${event.round}: ${actorName} won RPS${movesSummary ? ` (${movesSummary})` : ''}.`;

    case 'build_castle':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 在城堡上寫下一字。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 在城堡上写下一字。`;
      }
      return `Round ${event.round}: ${actorName} built one castle character.`;

    case 'place_object':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 畫上了「${objName}」。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 画上了「${objName}」。`;
      }
      return `Round ${event.round}: ${actorName} placed ${objName}.`;

    case 'upgrade_object':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 強化了「${objName}」。`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 强化了「${objName}」。`;
      }
      return `Round ${event.round}: ${actorName} upgraded ${objName}.`;

    case 'attack': {
      const dmg = event.damage ?? 1;
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 使用「${objName}」攻擊「${targetName}」，造成 ${dmg} 點傷害！`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 使用「${objName}」攻击「${targetName}」，造成 ${dmg} 点伤害！`;
      }
      return `Round ${event.round}: ${actorName} attacked ${targetName} with ${objName} for ${dmg} damage!`;
    }

    case 'match_win':
      if (locale === 'zh-hant') {
        return `第 ${event.round} 回合：${actorName} 擊破對方城堡，天下太平獲勝！`;
      }
      if (locale === 'zh-hans') {
        return `第 ${event.round} 回合：${actorName} 击破对方城堡，天下太平获胜！`;
      }
      return `Round ${event.round}: ${actorName} destroyed the rival castle and won!`;
  }
}
