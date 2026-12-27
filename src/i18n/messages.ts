import type { GameHistoryEvent } from '../svg/sprites.ts';
import { formatHistoryEventWithMessages } from './history.ts';
import { EN, UI_EN } from './locales/en.ts';
import { UI_ZH_HANS, ZH_HANS } from './locales/zhHans.ts';
import { UI_ZH_HANT, ZH_HANT } from './locales/zhHant.ts';
import {
  DEFAULT_LOCALE,
  LOCALE_LABELS,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  type Locale,
  type Messages,
  type ObjectCopy,
  type RuleErrorCode,
  type StorageLike,
  type TransportStatus,
  type UiCopy,
} from './types.ts';

export {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  type Locale,
  type Messages,
  type ObjectCopy,
  type RuleErrorCode,
  type StorageLike,
  type TransportStatus,
  type UiCopy,
};

const DICTIONARIES: Record<Locale, Messages> = {
  'zh-hant': ZH_HANT,
  'zh-hans': ZH_HANS,
  en: EN,
};

const UI_COPY: Record<Locale, UiCopy> = {
  en: UI_EN,
  'zh-hant': UI_ZH_HANT,
  'zh-hans': UI_ZH_HANS,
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
  return formatHistoryEventWithMessages(locale, getMessages(locale), event);
}
