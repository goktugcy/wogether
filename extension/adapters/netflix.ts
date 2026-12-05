import { mediaFromUrl } from '../network';
import { NativeMediaAdapter, type WatchControl } from './media';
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
const PLAYER_ACTION = 'button, [role="button"]';
const REPORT = '[data-uia*="report" i], [data-uia*="flag-button" i]';
const FEEDBACK = '[data-uia*="feedback" i]';

function actionLabel(button: HTMLElement) {
  return `${button.getAttribute('aria-label') ?? ''} ${button.title}`;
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

function playerTopControl(previousAnchor?: HTMLElement): WatchControl | undefined {
  const player = document.querySelector<HTMLElement>(PLAYER);
  const controls = document.querySelector<HTMLElement>('[data-uia="controls-standard"]');
  const scope = player && controls && !player.contains(controls) ? document.body : player ?? controls ?? document.body;
  const fallback = document.fullscreenElement;
  const target = fallback instanceof HTMLElement && !(fallback instanceof HTMLVideoElement) ? fallback : document.body;
  const action = { variant: 'netflix-watch' as const, media: () => mediaFromUrl(location.href) };
  const buttons = [...scope.querySelectorAll<HTMLElement>(PLAYER_ACTION)];
  const reports = buttons.filter(button => button.matches(REPORT) || button.querySelector(REPORT)
    || /\b(?:report (?:a )?problem|report an issue)\b|sorun\s+bildir/i.test(actionLabel(button)));
  const previous = previousAnchor && scope.contains(previousAnchor) ? previousAnchor : undefined;
  let upperRight = reports.find(button => button.getClientRects().length)
    ?? (previous?.getClientRects().length ? previous : undefined);
  if (!upperRight) {
    // Netflix can rebuild the upper controls without identifying the flag by name.
    const bounds = scope.getBoundingClientRect();
    upperRight = buttons.filter(button => !button.matches(FEEDBACK) && !button.querySelector(FEEDBACK)
      && !/feedback|geri\s*bildirim/i.test(actionLabel(button)))
      .map(button => ({ button, rect: button.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width >= 16 && rect.height >= 16
        && rect.right > bounds.left + bounds.width * 0.6
        && rect.top >= bounds.top && rect.top < bounds.top + Math.min(108, bounds.height * 0.22))
      .sort((left, right) => left.rect.left - right.rect.left)[0]?.button;
  }
  upperRight ??= reports[0] ?? previous;
  if (upperRight) {
    return { ...action, target: controls?.contains(upperRight) ? controls : scope, placement: 'append', iconSizeFrom: upperRight };
  }
  if (!previousAnchor) return { ...action, target, placement: 'append' };
}

export function followNetflixControl(host: HTMLElement, anchor: HTMLElement): () => void {
  const mount = host.parentElement!;
  let frame = 0;
  let x = 0;
  let y = 0;

  function schedule() {
    frame ||= requestAnimationFrame(update);
  }

  function update() {
    frame = 0;
    const flag = anchor.getBoundingClientRect();
    let opacity = 1;
    let fullyFaded = false;
    let shared = false;
    let transitioning = false;
    for (let element: HTMLElement | null = anchor; element; element = element.parentElement) {
      shared ||= element === mount;
      const elementOpacity = Number(getComputedStyle(element).opacity);
      if (!shared) opacity *= elementOpacity;
      fullyFaded ||= elementOpacity === 0;
      transitioning ||= element.getAnimations().some(animation => animation instanceof CSSTransition && animation.playState === 'running');
    }
    const hidden = !flag.width || !flag.height
      || getComputedStyle(anchor).visibility !== 'visible' || fullyFaded || !!anchor.closest('[hidden]');
    host.toggleAttribute('data-watch-control-inactive', hidden);
    const logo = host.getBoundingClientRect();
    if (!hidden && logo.width && logo.height) {
      const scaleX = logo.width / host.offsetWidth;
      const scaleY = logo.height / host.offsetHeight;
      // Measure from the current position because Netflix can transform the controls' containing block.
      x = Math.round((x + (flag.left - logo.right) / scaleX - 6) * 4) / 4;
      y = Math.round((y + (flag.top + flag.height / 2 - logo.top - logo.height / 2) / scaleY) * 4) / 4;
      host.style.setProperty('--watch-control-x', `${x}px`);
      host.style.setProperty('--watch-control-y', `${y}px`);
      host.style.setProperty('--watch-control-opacity', String(opacity));
    }
    if (transitioning) schedule();
  }

  const onTransition = (event: Event) => {
    if (event.target instanceof Element && event.target.contains(anchor)) schedule();
  };
  const visibility = new MutationObserver(schedule);
  for (let element: HTMLElement | null = anchor; element; element = element.parentElement) {
    visibility.observe(element, { childList: element !== anchor,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-watch-room-layout'] });
  }
  const geometry = new ResizeObserver(schedule);
  geometry.observe(anchor);
  geometry.observe(mount);
  const revealEvents = ['pointerover', 'pointerout', 'focusin', 'focusout'];
  for (const event of revealEvents) document.addEventListener(event, schedule);
  document.addEventListener('transitionrun', onTransition);
  window.addEventListener('resize', schedule);
  update();
  return () => {
    cancelAnimationFrame(frame);
    visibility.disconnect();
    geometry.disconnect();
    for (const event of revealEvents) document.removeEventListener(event, schedule);
    document.removeEventListener('transitionrun', onTransition);
    window.removeEventListener('resize', schedule);
  };
}

export function netflixControls(previousAnchor?: HTMLElement): WatchControl[] {
  if (mediaFromUrl(location.href)?.platform === 'netflix') {
    const control = playerTopControl(previousAnchor);
    return control ? [control] : [];
  }
  const controls: WatchControl[] = [];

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
