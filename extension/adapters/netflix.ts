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

const CARD = '[data-uia="title-card"], .title-card-container, .slider-item';
const PREVIEW = '.previewModal--container, [data-uia="previewModal"]';
const DETAIL = '[data-uia="previewModal--details"], [data-uia="title-info-hook"], .previewModal--player-titleTreatmentWrapper, .buttonControls--container';
const PLAYER = '[data-uia="controls-standard"], [data-uia="player"], .watch-video';

export function netflixControls(): HTMLElement[] {
  const player = mediaFromUrl(location.href) && document.querySelector<HTMLElement>(PLAYER);
  const cards = [...document.querySelectorAll<HTMLElement>(CARD)]
    .filter(node => !node.parentElement?.closest(CARD) && !node.closest(PREVIEW));
  const previews = [...document.querySelectorAll<HTMLElement>(PREVIEW)]
    .filter(node => !node.parentElement?.closest(PREVIEW));
  const details = [...document.querySelectorAll<HTMLElement>(DETAIL)]
    .filter(node => !node.closest(PREVIEW) && !node.parentElement?.closest(DETAIL));
  return [...new Set([player, ...previews, ...details, ...cards]
    .filter((node): node is HTMLElement => !!node && (!!netflixMedia(node) || node === player)))];
}

export function netflixMedia(node: HTMLElement) {
  const links = [...node.querySelectorAll<HTMLAnchorElement>('a[href*="/watch/"], a[href*="/title/"]')];
  const parentLink = node.closest<HTMLAnchorElement>('a[href]');
  if (parentLink) links.unshift(parentLink);
  for (const link of links.sort((a, b) => Number(b.pathname.startsWith('/watch/')) - Number(a.pathname.startsWith('/watch/')))) {
    const media = mediaFromUrl(link.href, true);
    if (media) return media;
  }
  const id = node.dataset.videoid ?? node.dataset.titleId ?? node.dataset.videoId;
  if (id && /^\d{6,12}$/.test(id)) return { platform: 'netflix' as const, id };
  if (node.matches(`${DETAIL}, ${PLAYER}`)) return mediaFromUrl(location.href, true);
}
