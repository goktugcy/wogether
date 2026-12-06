import { browser } from 'wxt/browser';
import de from './public/_locales/de/messages.json';
import en from './public/_locales/en/messages.json';
import es from './public/_locales/es/messages.json';
import it from './public/_locales/it/messages.json';
import ja from './public/_locales/ja/messages.json';
import ko from './public/_locales/ko/messages.json';
import pt from './public/_locales/pt_BR/messages.json';
import ru from './public/_locales/ru/messages.json';
import tr from './public/_locales/tr/messages.json';
import zh from './public/_locales/zh_CN/messages.json';

export type MessageKey = keyof typeof en;
export type Notice = MessageKey | { text: string };

const catalogs = { tr, en, es, pt, ru, de, it, zh, ko, ja } satisfies Record<string, Record<MessageKey, { message: string }>>;

export type Language = keyof typeof catalogs;
export type LanguageChoice = Language | 'auto';

export const languageNames: Record<Language, string> = {
  tr: 'Türkçe', en: 'English', es: 'Español', pt: 'Português', ru: 'Русский',
  de: 'Deutsch', it: 'Italiano', zh: '中文（简体）', ko: '한국어', ja: '日本語',
};

const storageKey = 'language';
const listeners = new Set<() => void>();
let choice: LanguageChoice = 'auto';
let active = detectedLanguage();
let loading: Promise<void> | undefined;

function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(catalogs, value);
}

export function detectedLanguage(): Language {
  const tag = browser?.i18n?.getUILanguage?.() ?? globalThis.navigator?.language ?? 'en';
  const base = tag.toLowerCase().split(/[-_]/)[0];
  return isLanguage(base) ? base : 'en';
}

function apply(value: unknown) {
  choice = isLanguage(value) ? value : 'auto';
  active = choice === 'auto' ? detectedLanguage() : choice;
  for (const listener of listeners) listener();
}

export function loadLanguage(): Promise<void> {
  loading ??= (async () => {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && storageKey in changes) apply(changes[storageKey]?.newValue);
    });
    apply((await browser.storage.local.get(storageKey))[storageKey]);
  })();
  return loading;
}

export async function chooseLanguage(value: LanguageChoice) {
  apply(value);
  await browser.storage.local.set({ [storageKey]: value });
}

export const currentLanguage = () => active;
export const languageChoice = () => choice;

export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function translate(key: MessageKey, values?: Record<string, string | number>): string {
  const message = catalogs[active][key].message;
  return values ? message.replace(/\{(\w+)\}/g, (part, name: string) => String(values[name] ?? part)) : message;
}

export function noticeText(notice: Notice): string {
  if (typeof notice !== 'string') return notice.text;
  return Object.hasOwn(en, notice) ? translate(notice) : notice;
}
