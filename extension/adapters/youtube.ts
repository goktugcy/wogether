import { mediaFromUrl } from '../network';
import { NativeMediaAdapter, type WatchControl } from './media';

const PLAYER = '#movie_player';

export class YoutubeAdapter extends NativeMediaAdapter {
  protected findVideo() {
    return document.querySelector<HTMLVideoElement>(`${PLAYER} video.html5-main-video, ${PLAYER} video`) ?? undefined;
  }

  protected media() { return mediaFromUrl(location.href); }

  protected ad() {
    return !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting, #movie_player.ad-created .ytp-ad-player-overlay');
  }

  protected override live() {
    return this.video?.duration === Infinity || !!document.querySelector('ytd-watch-flexy[is-live-now]');
  }

  protected override get canAdjustRate() {
    return !!this.video && !this.live() && this.video.playbackRate > 0;
  }
}

const CARDS = 'ytd-rich-item-renderer, ytd-grid-video-renderer, yt-lockup-view-model';
const VIDEO_LINKS = 'a[href^="/watch?"], a[href^="https://www.youtube.com/watch?"]';

function visibleAnchor(selectors: string[]) {
  for (const selector of selectors) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (element.getClientRects().length && !element.closest('[hidden], a, button')) return element;
    }
  }
}

function cardMedia(card: HTMLElement) {
  for (const link of card.querySelectorAll<HTMLAnchorElement>(VIDEO_LINKS)) {
    const media = mediaFromUrl(link.href);
    if (media?.platform === 'youtube') return media;
  }
}

export function youtubeControls(): WatchControl[] {
  if (mediaFromUrl(location.href)?.platform === 'youtube') {
    const media = () => mediaFromUrl(location.href);
    // The menu wrapper stacks vertically, while the renderer aligns its actions in a row.
    const group = visibleAnchor([
      'ytd-watch-metadata #actions-inner > #menu ytd-menu-renderer > #top-level-buttons-computed',
      'ytd-watch-metadata #actions-inner > #menu ytd-menu-renderer > #flexible-item-buttons',
      'ytd-video-primary-info-renderer ytd-menu-renderer > #top-level-buttons-computed',
    ]);
    if (group?.parentElement) {
      const native = [...group.parentElement.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.offsetHeight > 0 && !button.closest('[hidden]'));
      return [{ target: group, placement: 'before', variant: 'youtube-watch', heightFrom: native, media }];
    }

    const actions = visibleAnchor([
      'ytd-watch-metadata #actions-inner',
      'ytd-watch-metadata #top-level-buttons-computed',
      'ytd-watch-metadata #actions',
      'ytd-video-primary-info-renderer #menu-container',
      '#below',
    ]);
    if (actions) return [{ target: actions, placement: 'append', variant: 'youtube', media }];

    const titleOrPlayer = visibleAnchor(['ytd-watch-metadata #title', 'ytd-watch-flexy #primary-inner > #player']);
    return titleOrPlayer ? [{ target: titleOrPlayer, placement: 'after', variant: 'youtube', media }] : [];
  }
  if (location.pathname !== '/') return [];

  const controls: WatchControl[] = [];
  const masthead = visibleAnchor(['#masthead #end', 'ytd-masthead #buttons']);
  if (masthead) controls.push({ target: masthead, placement: 'append', variant: 'youtube' });

  const feed = visibleAnchor(['ytd-browse[page-subtype="home"] ytd-rich-grid-renderer', 'ytd-rich-grid-renderer', 'ytd-browse[page-subtype="home"]']);
  if (!feed) return controls;
  for (const card of feed.querySelectorAll<HTMLElement>(CARDS)) {
    if (card.parentElement?.closest(CARDS) || !cardMedia(card)) continue;
    const target = card.querySelector<HTMLElement>('ytd-rich-grid-media, yt-lockup-view-model') ?? card;
    controls.push({ target, placement: 'append', variant: 'youtube-card', media: () => cardMedia(card) });
  }
  return controls;
}
