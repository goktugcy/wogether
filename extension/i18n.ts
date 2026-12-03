import { browser } from 'wxt/browser';
import english from './public/_locales/en/messages.json';

export function translate(key: keyof typeof english): string {
  return browser.i18n.getMessage(key) || english[key].message;
}
