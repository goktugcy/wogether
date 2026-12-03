import { mediaFromUrl } from '../network';
import { NativeMediaAdapter } from './media';
import { NETFLIX_REQUEST, NETFLIX_RESPONSE, type NetflixOperation } from './netflix-bridge';

const AD_SELECTORS = '[data-uia="ad-break"], [data-uia="ad-countdown"], [data-uia="ad-badge"], [data-uia="ad-progress-bar"]';

function playerAction(op: NetflixOperation, seconds?: number): boolean {
  const id = crypto.randomUUID();
  let accepted = false;
  function receive(event: Event) {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string' || event.detail.length > 150) return;
    try {
      const reply = JSON.parse(event.detail);
      accepted ||= reply.id === id && reply.accepted === true;
    } catch { /* Ignore non-player responses. */ }
  }
  window.addEventListener(NETFLIX_RESPONSE, receive);
  try {
    window.dispatchEvent(new CustomEvent(NETFLIX_REQUEST, { detail: JSON.stringify({ id, op, seconds }) }));
  } finally {
    window.removeEventListener(NETFLIX_RESPONSE, receive);
  }
  return accepted;
}

export class NetflixAdapter extends NativeMediaAdapter {
  protected findVideo() {
    return document.querySelector<HTMLVideoElement>(
      '[data-uia="video-canvas"] video, .watch-video video, .VideoContainer video, [data-uia="player"] video',
    ) ?? (this.media() ? [...document.querySelectorAll('video')].find(video => video.videoWidth >= 320) : undefined);
  }
  protected media() { return mediaFromUrl(location.href); }
  protected ad() { return !!document.querySelector(AD_SELECTORS); }
  protected override get canAdjustRate() { return false; }

  override async play() {
    if (!this.ad() && !playerAction('play')) await super.play();
  }
  override pause() {
    if (!this.ad() && !playerAction('pause')) super.pause();
  }
  override seek(seconds: number) {
    if (!this.ad() && !playerAction('seek', seconds)) super.seek(seconds);
  }
}

const PREVIEW = '.previewModal--container, .mini-modal, [data-uia*="MINI_MODAL" i], a[href*="/title/"]';
const DETAILS = '[data-uia="modal-motion-container-DETAIL_MODAL"], .detail-modal';
const ACTIONS = '[data-uia="mini-modal-controls"], .buttonControls--container';
const PLAY = 'a[href*="/watch/"], button[data-uia^="play-button"], button[data-uia="play-video-button"]';
const MY_LIST = 'button[data-uia="add-to-my-list"], button[data-uia="remove-from-my-list"]';
const PLAYER = '[data-uia="player"], .watch-video';

export interface WatchControl {
  target: HTMLElement;
  placement: 'append' | 'after' | 'before';
  iconSizeFrom?: HTMLButtonElement;
  playSizeFrom?: HTMLElement;
  media: () => ReturnType<typeof mediaFromUrl>;
  nativePlay?: HTMLButtonElement;
}

function playbackAction(scope: HTMLElement) {
  return [...scope.querySelectorAll<HTMLAnchorElement | HTMLButtonElement>(PLAY)]
    .find(play => play.getClientRects().length && (play instanceof HTMLButtonElement
      ? !play.disabled : mediaFromUrl(play.href)?.platform === 'netflix'));
}

function rowItem(row: HTMLElement, target: HTMLElement) {
  while (target.parentElement && target.parentElement !== row) target = target.parentElement;
  return target;
}

function playbackControl(play: HTMLAnchorElement | HTMLButtonElement) {
  return {
    media: () => play instanceof HTMLAnchorElement ? mediaFromUrl(play.href) : undefined,
    nativePlay: play instanceof HTMLButtonElement ? play : undefined,
  };
}

export function netflixControls(): WatchControl[] {
  const controls: WatchControl[] = [];
  const player = mediaFromUrl(location.href) && (document.querySelector<HTMLElement>('[data-uia="controls-standard"]')
    ?? document.querySelector<HTMLElement>(PLAYER));
  if (player) controls.push({ target: player, placement: 'append', media: () => mediaFromUrl(location.href) });

  for (const row of document.querySelectorAll<HTMLElement>(`[data-uia="billboard-actions"], :is(${DETAILS}) :is(${ACTIONS})`)) {
    const play = playbackAction(row);
    if (play) {
      const button = play.querySelector<HTMLButtonElement>('button') ?? play;
      controls.push({ target: rowItem(row, play), placement: 'after', playSizeFrom: button, ...playbackControl(play) });
    }
  }

  for (const myList of document.querySelectorAll<HTMLButtonElement>(MY_LIST)) {
    if (myList.closest(DETAILS) || !myList.getClientRects().length) continue;
    const preview = myList.closest<HTMLElement>(PREVIEW);
    const actions = myList.closest<HTMLElement>(ACTIONS);
    const boundary = preview instanceof HTMLAnchorElement ? preview.parentElement : preview;
    const scope = actions && playbackAction(actions) ? actions : boundary;
    if (!scope) continue;

    for (let row = myList.parentElement; row && scope.contains(row); row = row.parentElement) {
      const play = playbackAction(row);
      if (!play) continue;
      const target = rowItem(row, myList);
      if (target !== rowItem(row, play)) {
        controls.push({ target, placement: 'before', iconSizeFrom: myList, ...playbackControl(play) });
        break;
      }
    }
  }
  return controls;
}
