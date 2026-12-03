import { mediaFromUrl } from '../network';
import { NativeMediaAdapter } from './media';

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

export function youtubeControls(): HTMLElement[] {
  if (!mediaFromUrl(location.href)) return [];
  const anchor = document.querySelector<HTMLElement>(
    'ytd-watch-metadata #top-level-buttons-computed, ytd-watch-metadata #actions-inner, #menu-container #top-level-buttons-computed',
  );
  return anchor ? [anchor] : [];
}
