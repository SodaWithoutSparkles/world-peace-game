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
  appSubtitle: '雙人紙筆對戰',
  languageLabel: '語言',
  rulesHeading: '遊戲規則',
  rulesSummary: '包剪揼每贏一局，就寫一個字築城。上排寫「天下」，下排寫「太平」。寫完四字後，每贏一局可建造、升級或攻擊一次。先打破對手的盾牌和城牆，再攻陷城堡就贏了！',
  castleRuleHint: '每贏一局，寫一個字築城。',
  castleCompleteHint: '城堡建好了！可以建造、升級或攻擊。',
  castleCharsLabel: '城堡進度',
  castleHpLabel: '城防值',
  castleDestroyedLabel: '已摧毀',
  youBadge: '你',
  opponentBadge: '對手',
  playerNames: {
    P1: '藍筆',
    P2: '紅筆',
  },
  roomHeading: '邀請朋友',
  createRoom: '建立房間',
  joinRoom: '加入房間',
  roomIdLabel: '房號',
  copyInvite: '複製連結',
  copiedInvite: '已複製',
  inviteQrHint: '請朋友掃描 QR 碼或開啟邀請連結加入。',
  waitingPeer: '等待對手加入…',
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
  rpsHeading: '包剪揼',
  rpsMoves: {
    rock: '揼',
    paper: '包',
    scissors: '剪',
  },
  rpsPickPrompt: '請出拳！',
  rpsCommittedWaiting: '等待對手出拳…',
  rpsRevealingPrompt: '揭曉結果…',
  rpsOpponentCommitted: '對手已出拳。',
  actionHeading: '勝方行動',
  yourTurnPrompt: '你贏了這局！輪到你行動。',
  opponentTurnPrompt: '對手正在行動…',
  buildCastleBtn: '寫字築城',
  placeObjectBtn: '建造',
  upgradeObjectBtn: '升級',
  attackBtn: '攻擊',
  slotLabel: '欄位 #{slot}',
  targetLabel: '攻擊目標',
  castleTargetLabel: '對方城堡',
  levelLabel: '等級 {level}',
  hpLabel: '耐久 {hp}/{maxHp}',
  objects: {
    gun: {
      name: '大砲',
      shortDesc: '可重複開火，每次造成 1／2／3 點傷害。',
    },
    shield: {
      name: '盾牌',
      shortDesc: '保護城堡，耐久值為 2／4／6。',
    },
    wall: {
      name: '城牆',
      shortDesc: '抵擋砲火，耐久值為 2／3／4。',
    },
    bomb: {
      name: '炸彈',
      shortDesc: '只能用一次，造成 2／3／4 點傷害，餘力可波及下一個目標。',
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
  battleLogHeading: '對戰紀錄',
  emptyLog: '暫時沒有紀錄。',
  victoryBanner: '天下太平！你贏了！',
  defeatBanner: '你的城堡失守了！',
  playAgainHint: '對手同意後，即可在原房間再來一局。',
  errors: {
    CommitTamperError: '出拳內容有變，無法確認這局的結果。',
    CastleIncompleteError: '請先寫完「天下太平」。',
    CastleAlreadyCompleteError: '城堡已經建好了。',
    GameRuleError: '現在不能這樣做。',
    InvalidInviteError: '邀請連結無效，請貼上完整連結。',
    NetworkError: '連線失敗，請檢查網絡再試。',
  },
};

const ZH_HANS: Messages = {
  locale: 'zh-hans',
  localeLabel: '简体中文',
  appTitle: '天下太平',
  appSubtitle: '双人纸笔对战',
  languageLabel: '语言',
  rulesHeading: '游戏规则',
  rulesSummary: '猜拳每赢一局，就写一个字筑城。上排写“天下”，下排写“太平”。写完四字后，每赢一局可建造、升级或攻击一次。先打破对手的盾牌和城墙，再攻陷城堡就赢了！',
  castleRuleHint: '每赢一局，写一个字筑城。',
  castleCompleteHint: '城堡建好了！可以建造、升级或攻击。',
  castleCharsLabel: '城堡进度',
  castleHpLabel: '城防值',
  castleDestroyedLabel: '已摧毁',
  youBadge: '你',
  opponentBadge: '对手',
  playerNames: {
    P1: '蓝笔',
    P2: '红笔',
  },
  roomHeading: '邀请朋友',
  createRoom: '创建房间',
  joinRoom: '加入房间',
  roomIdLabel: '房号',
  copyInvite: '复制链接',
  copiedInvite: '已复制',
  inviteQrHint: '请朋友扫描二维码或打开邀请链接加入。',
  waitingPeer: '等待对手加入…',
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
  rpsHeading: '猜拳',
  rpsMoves: {
    rock: '石头',
    paper: '布',
    scissors: '剪刀',
  },
  rpsPickPrompt: '请出拳！',
  rpsCommittedWaiting: '等待对手出拳…',
  rpsRevealingPrompt: '揭晓结果…',
  rpsOpponentCommitted: '对手已出拳。',
  actionHeading: '胜方行动',
  yourTurnPrompt: '你赢了这局！轮到你行动。',
  opponentTurnPrompt: '对手正在行动…',
  buildCastleBtn: '写字筑城',
  placeObjectBtn: '建造',
  upgradeObjectBtn: '升级',
  attackBtn: '攻击',
  slotLabel: '槽位 #{slot}',
  targetLabel: '攻击目标',
  castleTargetLabel: '对方城堡',
  levelLabel: '等级 {level}',
  hpLabel: '耐久 {hp}/{maxHp}',
  objects: {
    gun: {
      name: '火炮',
      shortDesc: '可重复开火，每次造成 1／2／3 点伤害。',
    },
    shield: {
      name: '盾牌',
      shortDesc: '保护城堡，耐久值为 2／4／6。',
    },
    wall: {
      name: '城墙',
      shortDesc: '抵挡炮火，耐久值为 2／3／4。',
    },
    bomb: {
      name: '炸弹',
      shortDesc: '只能用一次，造成 2／3／4 点伤害，余力可波及下一个目标。',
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
  battleLogHeading: '对战记录',
  emptyLog: '暂无记录。',
  victoryBanner: '天下太平！你赢了！',
  defeatBanner: '你的城堡失守了！',
  playAgainHint: '对手同意后，即可在原房间再来一局。',
  errors: {
    CommitTamperError: '出拳内容有变，无法确认这局的结果。',
    CastleIncompleteError: '请先写完“天下太平”。',
    CastleAlreadyCompleteError: '城堡已经建好了。',
    GameRuleError: '现在不能这样做。',
    InvalidInviteError: '邀请链接无效，请粘贴完整链接。',
    NetworkError: '连接失败，请检查网络后重试。',
  },
};

const EN: Messages = {
  locale: 'en',
  localeLabel: 'English',
  appTitle: 'World Peace',
  appSubtitle: 'A pen-and-paper duel for two',
  languageLabel: 'Language',
  rulesHeading: 'Rules',
  rulesSummary: 'Win rock-paper-scissors to write one character of your castle. Write 天下 across the top and 太平 below. After all four, each win lets you build, upgrade or attack once. Break through shields and walls, then destroy the rival castle to win!',
  castleRuleHint: 'Each win adds one character to your castle.',
  castleCompleteHint: 'Castle complete! You can build, upgrade or attack.',
  castleCharsLabel: 'Castle Progress',
  castleHpLabel: 'Castle HP',
  castleDestroyedLabel: 'Destroyed',
  youBadge: 'You',
  opponentBadge: 'Rival',
  playerNames: {
    P1: 'Blue',
    P2: 'Red',
  },
  roomHeading: 'Invite a friend',
  createRoom: 'Create room',
  joinRoom: 'Join room',
  roomIdLabel: 'Room ID',
  copyInvite: 'Copy link',
  copiedInvite: 'Copied!',
  inviteQrHint: 'Your friend can scan the QR code or open the link to join.',
  waitingPeer: 'Waiting for your opponent…',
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
  rpsHeading: 'Rock, paper, scissors',
  rpsMoves: {
    rock: 'Rock',
    paper: 'Paper',
    scissors: 'Scissors',
  },
  rpsPickPrompt: 'Pick your move!',
  rpsCommittedWaiting: 'Waiting for your opponent…',
  rpsRevealingPrompt: 'Revealing moves…',
  rpsOpponentCommitted: 'Your opponent is ready.',
  actionHeading: 'Next action',
  yourTurnPrompt: 'You won the round! Your turn.',
  opponentTurnPrompt: 'Your opponent is playing…',
  buildCastleBtn: 'Build castle',
  placeObjectBtn: 'Build',
  upgradeObjectBtn: 'Upgrade',
  attackBtn: 'Attack',
  slotLabel: 'Slot #{slot}',
  targetLabel: 'Target',
  castleTargetLabel: 'Rival Castle',
  levelLabel: 'Lv.{level}',
  hpLabel: 'HP {hp}/{maxHp}',
  objects: {
    gun: {
      name: 'Cannon',
      shortDesc: 'Fires repeatedly for 1/2/3 damage per shot.',
    },
    shield: {
      name: 'Shield',
      shortDesc: 'Protects your castle with 2/4/6 HP.',
    },
    wall: {
      name: 'Wall',
      shortDesc: 'Absorbs enemy fire with 2/3/4 HP.',
    },
    bomb: {
      name: 'Bomb',
      shortDesc: 'Deals 2/3/4 damage once. Excess damage hits the next target.',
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
  battleLogHeading: 'Battle log',
  emptyLog: 'No moves yet.',
  victoryBanner: 'You won the match!',
  defeatBanner: 'Your castle fell!',
  playAgainHint: 'Play again in this room if your opponent agrees.',
  errors: {
    CommitTamperError: 'A move changed. We couldn’t verify the result.',
    CastleIncompleteError: 'Write all four castle characters first.',
    CastleAlreadyCompleteError: 'Your castle is already complete.',
    GameRuleError: 'You can’t do that right now.',
    InvalidInviteError: 'Invalid invite. Paste the full link.',
    NetworkError: 'Connection failed. Check your network and try again.',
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

const UI_EN = {
  menu: 'Menu',
  help: 'Help & rules',
  noMoves: 'All six spots are full and no moves remain.',
  close: 'Close',
  back: 'Back',
  leaveRoom: 'Leave room',
  leaveConfirm: 'Leave this room?',
  cancel: 'Cancel',
  debug: 'Debug',
  copyDebug: 'Copy diagnostics',
  debugCopied: 'Diagnostics copied',
  invite: 'Invite',
  pasteInvite: 'Paste invite link',
  castle: 'Castle',
  writeChar: 'Write {char}',
  draw: 'Tie!',
  youWonRound: 'You won the round!',
  chooseShape: 'What will you draw?',
  reserveWeapon: 'Keep a slot for a weapon, or you may run out of moves.',
  chooseSlot: 'Tap an empty spot',
  chooseUpgrade: 'Tap what you want to upgrade',
  chooseAttacker: 'Tap a cannon or bomb',
  chooseTarget: 'Tap your target',
  chooseAction: 'Choose an action',
  retry: 'Try again',
  connecting: 'Connecting…',
  connectingVia: 'Connecting via {method}',
  connectingWaitPeer: 'Connected via {method}, waiting for opponent…',
  connectionTimeout: 'Connection timed out.',
  tipLabel: 'Tip',
  disconnected: 'Connection lost',
  startNewGame: 'New game',
  orJoin: 'Or join an existing room',
  orCreate: 'Or create a new room',
  rematch: 'Play again',
  rematchOffer: 'Your opponent wants a rematch.',
  rematchWaiting: 'Waiting for a reply…',
  rematchDeclined: 'Rematch declined.',
  opponentLeft: 'Your opponent left.',
  accept: 'Accept',
  decline: 'Decline',
};

const UI_COPY: Record<Locale, typeof UI_EN> = {
  en: UI_EN,
  'zh-hant': {
    menu: '選單',
    help: '玩法與規則',
    noMoves: '六格已滿，沒有可用的行動。',
    close: '關閉',
    back: '返回',
    leaveRoom: '離開房間',
    leaveConfirm: '要離開這個房間嗎？',
    cancel: '取消',
    debug: '除錯',
    copyDebug: '複製診斷資料',
    debugCopied: '已複製診斷資料',
    invite: '邀請',
    pasteInvite: '貼上邀請連結',
    castle: '城堡',
    writeChar: '寫下「{char}」',
    draw: '平手！',
    youWonRound: '你贏了這局！',
    chooseShape: '想畫甚麼？',
    reserveWeapon: '記得為武器留一格，否則可能無法行動。',
    chooseSlot: '點選空位',
    chooseUpgrade: '點選要升級的武器或防具',
    chooseAttacker: '點選大砲或炸彈',
    chooseTarget: '點選攻擊目標',
    chooseAction: '選擇行動',
    retry: '重試',
    connecting: '連線中…',
    connectingVia: '正透過 {method} 連線',
    connectingWaitPeer: '已透過 {method} 連線，等待對手回應…',
    connectionTimeout: '連線逾時。',
    tipLabel: '小提示',
    disconnected: '連線中斷',
    startNewGame: '新對局',
    orJoin: '或加入已有的房間',
    orCreate: '或建立新房間',
    rematch: '再來一局',
    rematchOffer: '對手想再來一局，接受嗎？',
    rematchWaiting: '等待對手回覆…',
    rematchDeclined: '已婉拒再戰邀請。',
    opponentLeft: '對手已離開。',
    accept: '接受',
    decline: '婉拒',
  },
  'zh-hans': {
    menu: '菜单',
    help: '玩法与规则',
    noMoves: '六格已满，没有可用的行动。',
    close: '关闭',
    back: '返回',
    leaveRoom: '离开房间',
    leaveConfirm: '要离开这个房间吗？',
    cancel: '取消',
    debug: '调试',
    copyDebug: '复制诊断信息',
    debugCopied: '已复制诊断信息',
    invite: '邀请',
    pasteInvite: '粘贴邀请链接',
    castle: '城堡',
    writeChar: '写下“{char}”',
    draw: '平局！',
    youWonRound: '你赢了这局！',
    chooseShape: '想画什么？',
    reserveWeapon: '记得为武器留一格，否则可能无法行动。',
    chooseSlot: '点选空位',
    chooseUpgrade: '点选要升级的武器或防具',
    chooseAttacker: '点选火炮或炸弹',
    chooseTarget: '点选攻击目标',
    chooseAction: '选择行动',
    retry: '重试',
    connecting: '连接中…',
    connectingVia: '正在通过 {method} 连接',
    connectingWaitPeer: '已通过 {method} 连接，等待对手响应…',
    connectionTimeout: '连接超时。',
    tipLabel: '小提示',
    disconnected: '连接中断',
    startNewGame: '新对局',
    orJoin: '或加入已有的房间',
    orCreate: '或创建新房间',
    rematch: '再来一局',
    rematchOffer: '对手想再来一局，接受吗？',
    rematchWaiting: '等待对手回复…',
    rematchDeclined: '已拒绝再战邀请。',
    opponentLeft: '对手已离开。',
    accept: '接受',
    decline: '拒绝',
  },
};

export function getUiCopy(locale: Locale) {
  const msg = getMessages(locale);
  return {
    ...UI_COPY[msg.locale],
    howToPlay: locale === 'en' ? 'How to play' : '操作指南',
    place: msg.placeObjectBtn,
    upgrade: msg.upgradeObjectBtn,
    attack: msg.attackBtn,
    lobbyTagline: msg.appSubtitle,
    inviteFriend: msg.roomHeading,
    waiting: msg.waitingPeer,
  };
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
