import { browser } from 'wxt/browser';
import english from './public/_locales/en/messages.json';

export function translate(key: keyof typeof english, values?: Record<string, string | number>): string {
  const message = browser.i18n.getMessage(key) || english[key].message;
  return values ? message.replace(/\{(\w+)\}/g, (part, name: string) => String(values[name] ?? part)) : message;
}
