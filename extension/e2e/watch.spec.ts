import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const BACKEND = 'http://127.0.0.1:8787';
const VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function silentMedia() {
  const samples = 8000 * 20;
  const wave = Buffer.alloc(44 + samples, 128);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(36 + samples, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(8000, 28);
  wave.writeUInt16LE(1, 32);
  wave.writeUInt16LE(8, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(samples, 40);
  return `data:audio/wav;base64,${wave.toString('base64')}`;
}
const FIXTURE = `<!doctype html><ytd-watch-metadata><div id="top-level-buttons-computed"><button>Share</button></div></ytd-watch-metadata>
<button id="fullscreen" onclick="document.getElementById('movie_player').requestFullscreen()">Fullscreen</button>
<div id="movie_player" style="width:800px;height:440px;background:#333"><video class="html5-main-video" muted preload="auto" src="${silentMedia()}"></video></div>`;

interface Node {
  nodeId: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: Node[];
  shadowRoots?: Node[];
}

async function shadowNode(page: Page, selector: (node: Node) => boolean): Promise<number | undefined> {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const search = (node: Node): number | undefined => {
      if (selector(node)) return node.nodeId;
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const found = search(child);
        if (found) return found;
      }
    };
    return search(root);
  } finally { await session.detach(); }
}

function hasText(node: Node, text: string) {
  return node.children?.some(child => child.nodeValue === text);
}

async function extensionButton(page: Page, name: string) {
  const session = await page.context().newCDPSession(page);
  let id: number | undefined;
  try {
    await expect.poll(async () => {
      const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      function find(node: Node): number | undefined {
        if (node.nodeName === 'BUTTON' && hasText(node, name)) return node.nodeId;
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
          const result = find(child);
          if (result) return result;
        }
      }
      id = find(root);
      return !!id;
    }).toBe(true);
    await page.bringToFront();
    await session.send('DOM.scrollIntoViewIfNeeded', { nodeId: id });
    const { model } = await session.send('DOM.getBoxModel', { nodeId: id });
    await page.mouse.click((model.content[0]! + model.content[4]!) / 2, (model.content[1]! + model.content[5]!) / 2);
  } finally { await session.detach(); }
}

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'watch-chromium-'));
  const bundle = join(directory, 'extension');
  await cp(resolve('.output/chrome-mv3'), bundle, { recursive: true });
  const manifestPath = join(bundle, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // Grant this fixture's loopback origin so headless Chromium has no permission dialog.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium',
    timeout: 10_000,
    args: [`--disable-extensions-except=${bundle}`, `--load-extension=${bundle}`, '--autoplay-policy=no-user-gesture-required'],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 9_000 });
  const options = new URL('/options.html', worker.url()).href;
  return {
    context, options,
    close: async () => { await context.close(); await rm(directory, { recursive: true }); },
  };
}

async function fixture(context: BrowserContext) {
  await context.route('https://www.youtube.com/**', route => route.fulfill({
    contentType: 'text/html', body: FIXTURE,
  }));
}

async function readInvite(host: Page) {
  let invite = '';
  await expect.poll(async () => {
    const session = await host.context().newCDPSession(host);
    try {
      const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      function find(node: Node): string | undefined {
        const attributes = node.attributes ?? [];
        const label = attributes.indexOf('aria-label');
        const value = attributes.indexOf('value');
        if (attributes[label + 1] === 'Invitation link' && value >= 0) return attributes[value + 1];
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
          const result = find(child);
          if (result) return result;
        }
      }
      invite = find(root) ?? '';
      return invite;
    } finally { await session.detach(); }
  }).toMatch(/\/join#[a-f0-9]{64}$/);
  return invite;
}

async function joinGuest(context: BrowserContext, options: string, invite: string) {
  const guest = await context.newPage();
  await guest.goto(options);
  await guest.getByLabel('Display name').fill('Guest');
  await guest.getByLabel('Invitation link').fill(invite);
  await guest.getByRole('button', { name: 'Join room' }).click();
  await expect(guest).toHaveURL(VIDEO);
  await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Play room'))).toBeTruthy();
  return guest;
}

async function configureHost(context: BrowserContext, options: string) {
  const settings = await context.newPage();
  await settings.goto(options);
  await settings.getByLabel('Display name').fill('Host');
  await settings.getByLabel('Server address').fill(BACKEND);
  await settings.getByRole('button', { name: 'Verify and save' }).click();
  await expect(settings.getByRole('status')).toHaveText('Server verified. Settings saved.');
  await settings.close();
}

test('one native button, two guest sessions, synchronized play, pause, refresh, and fullscreen', async () => {
  const extension = await setup();
  const { context, options } = extension;
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    const errors: string[] = [];
    host.on('pageerror', error => errors.push(error.message));
    await host.goto(VIDEO);
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Watch Together'))).toBeTruthy();
    await host.evaluate(() => {
      const buttons = document.querySelector('#top-level-buttons-computed')!;
      buttons.append(document.createElement('span'));
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await expect.poll(() => host.locator('#top-level-buttons-computed > span').count()).toBe(2);
    await extensionButton(host, 'Watch Together');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, options, await readInvite(host));
    await extensionButton(guest, 'Play room');
    const paused = (page: Page) => page.locator('video').evaluate(video => (video as HTMLVideoElement).paused);
    await expect.poll(() => paused(host)).toBe(false);
    await expect.poll(() => paused(guest)).toBe(false);
    await guest.locator('video').evaluate(video => (video as HTMLVideoElement).pause());
    await expect.poll(() => paused(host)).toBe(true);
    await guest.reload();
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Play room'))).toBeTruthy();
    await host.bringToFront();
    await host.getByRole('button', { name: 'Fullscreen' }).click();
    await expect.poll(() => host.evaluate(() => document.fullscreenElement?.id)).toBe('movie_player');
    await expect.poll(() => host.locator('#movie_player > div').count()).toBe(1);
    expect(errors).toEqual([]);
  } finally { await extension.close(); }
});

test('two room clients play and pause native YouTube playback', async () => {
  test.skip(process.env.WATCH_LIVE !== '1', 'Requires direct public YouTube playback access.');
  const { context, options, close } = await setup();
  try {
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO, { waitUntil: 'domcontentloaded' });
    await expect(host.locator('#movie_player video')).toBeAttached();
    await extensionButton(host, 'Watch Together');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, options, await readInvite(host));
    await extensionButton(guest, 'Play room');
    const playing = (page: Page) => page.locator('#movie_player video').first().evaluate(node => {
      const video = node as HTMLVideoElement;
      return !video.paused && video.currentTime > 0.35;
    });
    await expect.poll(() => playing(host), { timeout: 12_000 }).toBe(true);
    await expect.poll(() => playing(guest), { timeout: 12_000 }).toBe(true);
    await guest.locator('#movie_player video').first().evaluate(node => (node as HTMLVideoElement).pause());
    await expect.poll(() => host.locator('#movie_player video').first().evaluate(node => (node as HTMLVideoElement).paused)).toBe(true);
  } finally { await close(); }
});
