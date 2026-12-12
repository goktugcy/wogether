import { browser } from 'wxt/browser';
import { isAvatar, type Profile } from './profile';

export interface Preferences extends Profile { backend: string; diagnostics: boolean }
export interface Session { backend: string; credential: string; roomId: string }

const sessionPrefix = 'room:';
const sessionKey = (tab: number) => `${sessionPrefix}${tab}`;
export const profileNameKey = 'profileName';
export const profileAvatarKey = 'profileAvatar';

export async function preferences(): Promise<Preferences & { savedBackend?: string }> {
  const data = await browser.storage.local.get(['preferences', profileNameKey, profileAvatarKey]);
  const saved = data.preferences as Partial<Preferences> | undefined;
  const name = data[profileNameKey];
  const avatar = data[profileAvatarKey];
  return {
    backend: saved?.backend ?? '',
    diagnostics: saved?.diagnostics ?? false,
    name: typeof name === 'string' ? name : saved?.name ?? 'Guest',
    avatar: isAvatar(avatar) ? avatar : null,
    savedBackend: saved?.backend,
  };
}

export async function savePreferences(value: Partial<Pick<Preferences, 'backend' | 'diagnostics'>>) {
  const data = await browser.storage.local.get('preferences');
  const saved = data.preferences as Partial<Preferences> | undefined;
  await browser.storage.local.set({ preferences: { name: 'Guest', diagnostics: false, ...saved, ...value } });
}

export async function saveProfile({ name, avatar }: Partial<Profile>) {
  await browser.storage.local.set({
    ...name !== undefined && { [profileNameKey]: name.trim() },
    ...avatar !== undefined && { [profileAvatarKey]: avatar },
  });
}

export const privacyPolicyUrl = 'https://wogether.live/privacy/';
// Raise this when the privacy notice changes enough that everyone must agree to it again.
export const privacyNoticeVersion = 4;
export const privacyConsentKey = 'privacyConsent';

export async function privacyAccepted() {
  const consent = (await browser.storage.local.get(privacyConsentKey))[privacyConsentKey] as { version?: number } | undefined;
  return consent?.version === privacyNoticeVersion;
}

export async function setPrivacyConsent(accepted: boolean) {
  if (accepted) await browser.storage.local.set({ [privacyConsentKey]: { version: privacyNoticeVersion } });
  else await browser.storage.local.remove(privacyConsentKey);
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

export async function reactionUsage(): Promise<Record<string, number>> {
  const { reactionUsage: usage } = await browser.storage.local.get('reactionUsage');
  return typeof usage === 'object' && usage !== null ? usage as Record<string, number> : {};
}

let reactionWrites: Promise<unknown> = Promise.resolve();

// Rapid taps would otherwise read the same count and lose increments.
export function recordReaction(emoji: string): Promise<Record<string, number>> {
  const write = reactionWrites.then(async () => {
    const usage = await reactionUsage();
    usage[emoji] = (typeof usage[emoji] === 'number' ? usage[emoji] : 0) + 1;
    await browser.storage.local.set({ reactionUsage: usage });
    return usage;
  });
  reactionWrites = write.catch(() => undefined);
  return write;
}
