import type { ReactionEmoji } from './protocol/generated';
import type { MessageKey } from './i18n';

// The original reactions travel by name so extensions from 0.2.4 and earlier still show them.
const named = {
  heart: '❤️', laugh: '😂', fire: '🔥', clap: '👏', surprise: '😮', party: '🎉',
} satisfies Partial<Record<MessageKey, string>>;
const singleEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');

export const defaultReactions = ['❤️', '😂', '🔥', '👏', '🎉'];

export const emojiCatalog = [
  '😂', '🤣', '😅', '😆', '😁', '😊', '😉', '😇', '🥰', '😍', '🤩', '😘', '😋', '😜', '🤪', '😎',
  '🤓', '🧐', '🤔', '🤨', '😐', '🙄', '😏', '😬', '😮', '😲', '😳', '🥺', '😢', '😭', '😱', '😨',
  '😰', '😤', '😡', '🤬', '🤯', '😵‍💫', '🫣', '🤭', '🤫', '😴', '🥱', '🤢', '🤮', '🥶', '🥵', '💀',
  '👻', '🤡', '😈', '🙈', '🙉', '🙊', '👀', '👏', '🙌', '👍', '👎', '👌', '✌️', '🤞', '🤘', '👋',
  '🙏', '💪', '🫶', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '❤️‍🔥', '💯', '💥', '✨',
  '🔥', '⭐', '🎉', '🎊', '🥳', '🍿', '🎬', '📺', '🍕', '🍔', '🍫', '🥤', '🍻', '🥂', '☕', '🏆',
  '🎯', '💤', '🚀', '🌈', '🦄', '🐐',
];

export function reactionText(emoji: ReactionEmoji): string | undefined {
  if (Object.hasOwn(named, emoji)) return named[emoji as keyof typeof named];
  return emoji.length <= 64 && singleEmoji.test(emoji) ? emoji : undefined;
}

export function reactionLabel(text: string): MessageKey | undefined {
  return (Object.keys(named) as (keyof typeof named)[]).find(name => named[name] === text);
}

export function reactionCommand(text: string): ReactionEmoji {
  return reactionLabel(text) ?? text;
}

/** The most used reactions first, filled with the defaults until there are five. */
export function favoriteReactions(usage: Record<string, unknown>): string[] {
  const used = Object.entries(usage)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0 && emojiCatalog.includes(entry[0]))
    .sort(([, a], [, b]) => b - a)
    .map(([emoji]) => emoji);
  return [...new Set([...used, ...defaultReactions])].slice(0, defaultReactions.length);
}
