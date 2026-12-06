import { describe, expect, it } from 'vitest';
import { defaultReactions, emojiCatalog, favoriteReactions, reactionCommand, reactionText } from '../reactions';

describe('reactions', () => {
  it('shows the default five until the participant uses reactions', () => {
    expect(favoriteReactions({})).toEqual(['❤️', '😂', '🔥', '👏', '🎉']);
  });

  it('puts the most used reactions first and fills the rest with defaults', () => {
    expect(favoriteReactions({ '🎉': 2, '🍿': 5, hello: 9, '😴': 0 })).toEqual(['🍿', '🎉', '❤️', '😂', '🔥']);
    expect(favoriteReactions({ '🍿': 1, '😭': 4, '🤯': 3, '👀': 2, '🥳': 6, '💀': 5 })).toEqual(['🥳', '💀', '😭', '🤯', '👀']);
  });

  it('keeps names on the wire for the original reactions', () => {
    expect(reactionCommand('🎉')).toBe('party');
    expect(reactionCommand('🍿')).toBe('🍿');
    expect(reactionText('party')).toBe('🎉');
  });

  it('shows only a single emoji from the server', () => {
    expect(reactionText('👍🏽')).toBe('👍🏽');
    expect(reactionText('hello')).toBeUndefined();
    expect(reactionText('🔥🔥')).toBeUndefined();
    expect(reactionText('constructor')).toBeUndefined();
  });

  it('offers every default in a catalog of distinct emojis', () => {
    expect(new Set(emojiCatalog).size).toBe(emojiCatalog.length);
    expect(emojiCatalog.every(emoji => reactionText(emoji) === emoji)).toBe(true);
    expect(defaultReactions.every(emoji => emojiCatalog.includes(emoji))).toBe(true);
  });
});
