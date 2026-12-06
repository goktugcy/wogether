import { browser } from 'wxt/browser';

export interface Preferences { backend: string; name: string; diagnostics: boolean }
export interface Session { backend: string; credential: string; roomId: string }

export const hostedBackend = import.meta.env.WXT_HOSTED_URL?.trim() || '';
const sessionPrefix = 'room:';
const sessionKey = (tab: number) => `${sessionPrefix}${tab}`;

export async function preferences(): Promise<Preferences & { savedBackend?: string }> {
  const data = await browser.storage.local.get('preferences');
  const saved = data.preferences as Partial<Preferences> | undefined;
  return { backend: hostedBackend, name: 'Guest', diagnostics: false, ...saved, savedBackend: saved?.backend };
}

export async function savePreferences(value: Preferences) {
  await browser.storage.local.set({ preferences: value });
}

export async function tabSession(tab: number): Promise<Session | undefined> {
  const key = sessionKey(tab);
  return (await browser.storage.session.get(key))[key] as Session | undefined;
}

export async function hasRoomSessions() {
  return Object.keys(await browser.storage.session.get(null)).some(key => key.startsWith(sessionPrefix));
}

export async function saveSession(tab: number, value?: Session) {
  const key = sessionKey(tab);
  if (value) await browser.storage.session.set({ [key]: value });
  else await browser.storage.session.remove(key);
}
