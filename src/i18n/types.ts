import type {
  ObjectType,
  PlayerId,
  RpsMove,
} from '../game/types.ts';

export type Locale = 'zh-hant' | 'zh-hans' | 'en';

export const SUPPORTED_LOCALES = ['zh-hant', 'zh-hans', 'en'] as const;
export const DEFAULT_LOCALE: Locale = 'zh-hant';
export const LOCALE_STORAGE_KEY = 'wp_locale';

export const LOCALE_LABELS: Record<Locale, string> = {
  'zh-hant': '繁體中文',
  'zh-hans': '简体中文',
  en: 'English',
};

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

export interface UiCopy {
  menu: string;
  help: string;
  noMoves: string;
  close: string;
  back: string;
  leaveRoom: string;
  leaveConfirm: string;
  cancel: string;
  debug: string;
  copyDebug: string;
  debugCopied: string;
  invite: string;
  pasteInvite: string;
  castle: string;
  writeChar: string;
  draw: string;
  youWonRound: string;
  chooseShape: string;
  reserveWeapon: string;
  chooseSlot: string;
  chooseUpgrade: string;
  chooseAttacker: string;
  chooseTarget: string;
  chooseAction: string;
  retry: string;
  connecting: string;
  connectingVia: string;
  connectingWaitPeer: string;
  connectionTimeout: string;
  tipLabel: string;
  disconnected: string;
  startNewGame: string;
  orJoin: string;
  orCreate: string;
  rematch: string;
  rematchOffer: string;
  rematchWaiting: string;
  rematchDeclined: string;
  opponentLeft: string;
  accept: string;
  decline: string;
  publicRooms: string;
  publicRoomsEmpty: string;
  publicRoomsHint: string;
  publicRoomsError: string;
  publishRoom: string;
  unpublishRoom: string;
  publishingRoom: string;
  publishedRoomHint: string;
  publishFailed: string;
  createPublicRoom: string;
  joinShort: string;
  refresh: string;
  secondsAgo: string;
  practiceBot: string;
  practiceBotHint: string;
  botPickDifficulty: string;
  botEasy: string;
  botMedium: string;
  botHard: string;
  botEasyDesc: string;
  botMediumDesc: string;
  botHardDesc: string;
  botBadge: string;
}
