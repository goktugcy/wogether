import type { Avatar } from './protocol/generated';
import type { MessageKey } from './i18n';
import { browser } from 'wxt/browser';

export interface Profile {
  name: string;
  avatar: Avatar | null;
}

export const avatarLabels = {
  detective: 'avatarDetective',
  astronaut: 'avatarAstronaut',
  wizard: 'avatarWizard',
  pirate: 'avatarPirate',
  robot: 'avatarRobot',
  explorer: 'avatarExplorer',
  quby: 'avatarQuby',
} as const satisfies Record<Avatar, MessageKey>;

export function isAvatar(value: unknown): value is Avatar {
  return typeof value === 'string' && Object.hasOwn(avatarLabels, value);
}

export function avatarUrl(avatar: unknown) {
  return isAvatar(avatar) ? browser.runtime.getURL(`/avatars/${avatar}.webp`) : undefined;
}

export function validProfileName(name: string) {
  const trimmed = name.trim();
  return trimmed.length > 0 && [...trimmed].length <= 32
    && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(trimmed);
}
