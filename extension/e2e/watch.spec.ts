import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import type { browser } from 'wxt/browser';
import type { SyncMode } from '../protocol/generated';
import { privacyNoticeVersion } from '../storage';

const BACKEND = 'http://127.0.0.1:8787';
const VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const BUNDLE = `${['edge', 'opera'].find((name) => name === process.env.WATCH_TEST_BUNDLE) ?? 'chrome'}-mv3`;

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
const FIXTURE = `<!doctype html><ytd-app style="display:block"><ytd-watch-metadata><div id="top-level-buttons-computed"><button>Share</button></div></ytd-watch-metadata>
<button id="fullscreen" onclick="document.getElementById('movie_player').requestFullscreen()">Fullscreen</button>
<div id="movie_player" style="width:800px;height:440px;background:#333"><video class="html5-main-video" muted preload="auto" src="${silentMedia()}"></video></div></ytd-app>`;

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

function hasLabel(node: Node, label: string) {
  const attributes = node.attributes ?? [];
  return attributes.some((name, index) => index % 2 === 0 && name === 'aria-label' && attributes[index + 1] === label);
}

async function shadowPoint(page: Page, match: (node: Node) => boolean, name: string) {
  const session = await page.context().newCDPSession(page);
  let point: { x: number; y: number } | undefined;
  try {
    await page.bringToFront();
    await expect.poll(async () => {
      const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      function find(node: Node): number | undefined {
        if (match(node)) return node.nodeId;
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
          const result = find(child);
          if (result) return result;
        }
      }
      const id = find(root);
      if (!id) return false;
      try {
        await session.send('DOM.scrollIntoViewIfNeeded', { nodeId: id });
        const { object } = await session.send('DOM.resolveNode', { nodeId: id });
        const { result } = await session.send('Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: "function() { const r = this.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; const hit = this.getRootNode().elementFromPoint(x, y); return this.contains(hit) ? { x, y } : null; }",
          returnByValue: true,
        });
        point = result.value ?? undefined;
        return !!point;
      } catch {
        return false;
      }
    }, { timeout: 8000, message: `${name} is visible and accepts pointer input` }).toBe(true);
  } finally { await session.detach(); }
  if (!point) throw new Error(`${name} has no clickable position`);
  return point;
}

async function clickShadowElement(page: Page, match: (node: Node) => boolean, name: string, clicks = 1) {
  const point = await shadowPoint(page, match, name);
  for (let click = 0; click < clicks; click++) await page.mouse.click(point.x, point.y);
}

async function shadowVisibility(page: Page, match: (node: Node) => boolean) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (node: Node): number | undefined => {
      if (match(node)) return node.nodeId;
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
        const result = find(child);
        if (result) return result;
      }
    };
    const id = find(root);
    if (!id) return;
    const { object } = await session.send('DOM.resolveNode', { nodeId: id });
    const { result } = await session.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: 'function() { const style = getComputedStyle(this); return style.visibility === "visible" && style.opacity === "1"; }',
      returnByValue: true,
    });
    return result.value as boolean;
  } finally { await session.detach(); }
}

function extensionButton(page: Page, name: string, clicks?: number) {
  return clickShadowElement(page, node => node.nodeName === 'BUTTON' && !!(hasText(node, name) || hasLabel(node, name)), name, clicks);
}

async function setup(grantBackend = true, fakeMedia = false, consent = true) {
  const directory = await mkdtemp(join(tmpdir(), 'watch-chromium-'));
  const bundle = join(directory, 'extension');
  await cp(resolve(process.env.WATCH_TEST_OUTPUT ?? '.output', BUNDLE), bundle, { recursive: true });
  const manifestPath = join(bundle, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // Grant this fixture's loopback origin so headless Chromium has no permission dialog.
  if (grantBackend) manifest.host_permissions = [...manifest.host_permissions ?? [], 'http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium',
    locale: 'en-US',
    timeout: 10_000,
    args: [
      `--disable-extensions-except=${bundle}`, `--load-extension=${bundle}`, '--autoplay-policy=no-user-gesture-required',
      ...(fakeMedia ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []),
    ],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 9_000 });
  // Keep label assertions in English whatever the platform language is.
  await worker.evaluate(async ({ consent, version }) => {
    const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
    await chrome.storage.local.set({ language: 'en', ...consent && { privacyConsent: { version } } });
  }, { consent, version: Number(process.env.WATCH_TEST_CONSENT_VERSION ?? privacyNoticeVersion) });
  const options = new URL('/options.html', worker.url()).href;
  // Installing opens the privacy notice. Most tests begin after the participant has agreed to it.
  await expect.poll(() => context.pages().some(page => page.url() === options)).toBe(true);
  if (consent) await Promise.all(context.pages().filter(page => page.url() === options).map(page => page.close()));
  return {
    context, options, worker,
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

async function joinGuest(context: BrowserContext, invite: string) {
  const guest = await context.newPage();
  await guest.goto(invite, { waitUntil: 'commit' });
  await expect(guest).toHaveURL(VIDEO);
  await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();
  return guest;
}

async function configureHost(context: BrowserContext, options: string, name = 'Host') {
  const settings = await context.newPage();
  await settings.goto(options);
  await settings.getByLabel('Display name').fill(name);
  await settings.getByLabel('Server address').fill(BACKEND);
  await settings.getByRole('button', { name: 'Verify and save' }).click();
  await expect(settings.getByRole('status')).toHaveText('Server verified. Settings saved.');
  await settings.close();
}

test('a fresh install asks for privacy consent and a room server before Wogether connects', async () => {
  const { context, options, worker, close } = await setup(true, false, false);
  try {
    await fixture(context);
    const settings = context.pages().find(page => page.url() === options)!;
    await expect(settings.getByRole('heading', { name: 'Before you start' })).toBeVisible();
    await expect(settings.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', 'https://wogether.live/privacy/');
    await expect(settings.getByLabel('Server address')).toHaveCount(0);

    const popup = await context.newPage();
    await popup.goto(new URL('/popup.html', options).href);
    await expect(popup.getByText('Open Settings and agree to the privacy notice first.')).toBeVisible();
    await expect(popup.getByLabel('Server address')).toHaveCount(0);
    await popup.close();

    const video = await context.newPage();
    await video.goto(VIDEO);
    await extensionButton(video, 'Wogether');
    await expect.poll(() => shadowNode(video, node => !!hasText(node, 'Open Settings and agree to the privacy notice first.'))).toBeTruthy();
    expect(await shadowNode(video, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeUndefined();

    await settings.getByRole('button', { name: 'Agree and continue' }).click();
    await expect(settings.getByLabel('Server address')).toHaveValue('');
    await extensionButton(video, 'Wogether');
    await expect.poll(() => shadowNode(video, node => !!hasText(node, 'Open Settings and set up your room server first.'))).toBeTruthy();

    await settings.getByLabel('Display name').fill('Host');
    await settings.getByLabel('Server address').fill(BACKEND);
    await settings.getByRole('button', { name: 'Verify and save' }).click();
    await expect(settings.getByRole('status')).toHaveText('Server verified. Settings saved.');

    await extensionButton(video, 'Wogether');
    await expect.poll(() => shadowNode(video, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();

    await settings.getByRole('button', { name: 'Withdraw consent' }).click();
    await expect(settings.getByRole('status')).toHaveText(
      'Consent withdrawn. Wogether left the rooms open in your tabs and won’t contact a server until you agree again.',
    );
    await expect(settings.getByRole('heading', { name: 'Before you start' })).toBeVisible();
    await expect.poll(() => shadowNode(video, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeUndefined();
    await expect.poll(() => worker.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      return Object.keys(await chrome.storage.session.get(null)).filter(key => key.startsWith('room:'));
    })).toEqual([]);
  } finally { await close(); }
});

test('the toolbar popup saves the room server and joins a room from an invitation', async () => {
  const { context, options, worker, close } = await setup();
  try {
    await fixture(context);
    const popup = await context.newPage();
    await popup.goto(new URL('/popup.html', options).href);
    await expect(popup.getByRole('link', { name: 'Buy me a coffee' })).toHaveAttribute('href', 'https://buymeacoffee.com/goktugcy');
    await expect(popup.getByText('Wogether needs a room server')).toBeVisible();
    await popup.getByLabel('Server address').fill(BACKEND);
    await popup.getByRole('button', { name: 'Verify and save' }).click();
    await expect(popup.getByRole('status')).toHaveText('Server verified. Settings saved.');
    await expect(popup.getByText('Wogether needs a room server')).toHaveCount(0);
    expect(await worker.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      return (await chrome.storage.local.get('preferences')).preferences;
    })).toMatchObject({ backend: BACKEND, name: 'Guest' });

    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const invite = await readInvite(host);

    await popup.bringToFront();
    await popup.getByLabel('Invitation link').fill('https://example.com/not-an-invite');
    await popup.getByRole('button', { name: 'Join room' }).click();
    await expect(popup.getByRole('status')).toHaveText('Enter a valid Wogether invitation link.');
    await popup.getByLabel('Invitation link').fill(invite);
    const [guest] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Join room' }).click()]);
    await expect(guest).toHaveURL(VIDEO);
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();
  } finally { await close(); }
});

test('options wait for saved preferences before accepting edits', async () => {
  const { context, options, close } = await setup();
  try {
    const settings = await context.newPage();
    await settings.addInitScript(() => {
      const local = (globalThis as typeof globalThis & { chrome: typeof browser }).chrome.storage.local;
      const get = local.get.bind(local);
      const ready = new Promise<void>(resolve => {
        window.addEventListener('test:load-preferences', () => resolve(), { once: true });
      });
      Object.defineProperty(local, 'get', {
        value: async (key: string) => {
          await ready;
          return get(key);
        },
      });
    });
    await settings.goto(options);
    await expect(settings.getByRole('status')).toHaveText('Loading settings…');
    const server = settings.getByLabel('Server address');
    await expect(server).toHaveCount(0);
    await settings.evaluate(() => window.dispatchEvent(new Event('test:load-preferences')));
    await settings.getByLabel('Display name').fill('Host');
    await server.fill(BACKEND);
    await settings.getByRole('button', { name: 'Verify and save' }).click();
    await expect(settings.getByRole('status')).toHaveText('Server verified. Settings saved.');
  } finally { await close(); }
});

test('YouTube watch controls align with native actions and have a player layout fallback', async () => {
  const { context, options, close } = await setup();
  const fallback = 'https://www.youtube.com/watch?v=abcdefghijk';
  try {
    await context.route(VIDEO, route => route.fulfill({
      contentType: 'text/html',
      body: FIXTURE.replace(
        '<div id="top-level-buttons-computed"><button>Share</button></div>',
        `<div id="actions-inner" style="display:flex;flex-direction:column"><div id="menu">
          <ytd-menu-renderer style="display:flex;justify-content:flex-end;height:64px;padding:8px;overflow:auto hidden">
            <div id="top-level-buttons-computed" style="display:flex;overflow:hidden"><button style="height:40px">Share</button></div>
          </ytd-menu-renderer></div></div>`,
      ),
    }));
    await context.route(fallback, route => route.fulfill({
      contentType: 'text/html',
      body: FIXTURE.replace(/<ytd-watch-metadata>.*?<\/ytd-watch-metadata>/, '<div id="below"><h1>Video title</h1></div>'),
    }));
    await configureHost(context, options);
    const first = await context.newPage();
    await first.goto(VIDEO);
    const control = first.locator('ytd-menu-renderer > span.youtube-watch');
    const share = first.getByRole('button', { name: 'Share' });
    await expect(control).toBeVisible();
    await expect(first.locator('#top-level-buttons-computed > span.youtube-watch')).toHaveCount(0);
    const action = (await control.boundingBox())!;
    const native = (await share.boundingBox())!;
    expect(action.y).toBeCloseTo(native.y);
    expect(action.height).toBeCloseTo(native.height);
    expect(native.x - action.x - action.width).toBeCloseTo(8);
    await extensionButton(first, 'Wogether');
    await extensionButton(first, 'Invite');

    const second = await context.newPage();
    await second.goto(fallback);
    await expect(second.locator('#below > span.youtube')).toBeVisible();
    await extensionButton(second, 'Wogether');
    await extensionButton(second, 'Invite');
  } finally { await close(); }
});

test('YouTube home offers Wogether in the header and creates rooms for the selected video card', async () => {
  const { context, options, close } = await setup();
  const home = 'https://www.youtube.com/';
  const next = 'https://www.youtube.com/watch?v=abcdefghijk';
  try {
    await fixture(context);
    await context.route(home, route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><ytd-app>
      <ytd-masthead id="masthead" style="display:block"><div id="end"><button>Sign in</button></div></ytd-masthead>
      <ytd-browse page-subtype="home"><ytd-rich-grid-renderer style="display:block">
      <ytd-rich-item-renderer id="modern-card" style="display:block"><yt-lockup-view-model style="display:block">
        <a href="/watch?v=jNQXAC9IVRw">First video</a>
      </yt-lockup-view-model></ytd-rich-item-renderer>
      <ytd-rich-item-renderer id="legacy-card" style="display:block"><ytd-rich-grid-media style="display:block">
        <a href="/watch?v=jNQXAC9IVRw">Another video</a>
      </ytd-rich-grid-media></ytd-rich-item-renderer>
      <ytd-rich-item-renderer id="short-card" style="display:block"><a href="/shorts/abcdefghijk">Short</a></ytd-rich-item-renderer>
      </ytd-rich-grid-renderer></ytd-browse></ytd-app>`,
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(home);
    await expect(host.locator('#masthead #end > span.youtube')).toBeVisible();
    await expect(host.locator('#modern-card span.youtube-card')).toHaveCount(1);
    await expect(host.locator('#legacy-card span.youtube-card')).toBeVisible();
    await expect(host.locator('#short-card span.youtube-card')).toHaveCount(0);

    const openedSettings = context.waitForEvent('page');
    await host.locator('#masthead #end > span.youtube').click();
    const settings = await openedSettings;
    await expect(settings).toHaveURL(url => url.href === options
      || (url.href.startsWith('chrome://extensions/') && url.searchParams.get('options') === new URL(options).hostname));
    await settings.close();

    await host.locator('#legacy-card a').evaluate((link, target) => link.setAttribute('href', target), next);
    await host.locator('#legacy-card span.youtube-card').click();
    await expect(host).toHaveURL(next);
    await extensionButton(host, 'Invite');
    const guest = await context.newPage();
    await guest.goto(await readInvite(host), { waitUntil: 'commit' });
    await expect(guest).toHaveURL(next);
  } finally { await close(); }
});

test('a direct invitation joins the guest session and synchronizes playback, refresh, and fullscreen', async () => {
  const extension = await setup();
  const { context, options } = extension;
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    const errors: string[] = [];
    host.on('pageerror', error => errors.push(error.message));
    await host.goto(VIDEO);
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Wogether'))).toBeTruthy();
    await host.evaluate(() => {
      const buttons = document.querySelector('#top-level-buttons-computed')!;
      buttons.append(document.createElement('span'));
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await expect.poll(() => host.locator('#top-level-buttons-computed > span').count()).toBe(2);
    await extensionButton(host, 'Wogether');
    if (!process.env.WATCH_CALL_URL) {
      const callButton = (node: Node) => node.nodeName === 'BUTTON' && hasLabel(node, 'Voice and video');
      const callHint = (node: Node) => node.attributes?.includes('tooltip') === true
        && !!hasText(node, 'Ask the server administrator to enable LiveKit for calls.');
      await expect.poll(() => shadowNode(host, node => callButton(node) && node.attributes?.includes('aria-disabled') === true)).toBeTruthy();
      expect(await shadowVisibility(host, callHint)).toBe(false);
      const { x, y } = await shadowPoint(host, callButton, 'Voice and video');
      await host.mouse.move(x, y);
      await expect.poll(() => shadowVisibility(host, callHint)).toBe(true);
      await host.mouse.move(0, 0);
      await expect.poll(() => shadowVisibility(host, callHint)).toBe(false);
    }
    await extensionButton(host, 'Invite');
    const invite = await readInvite(host);
    const shareTargets: URL[] = [];
    await shadowNode(host, node => {
      const attributes = node.attributes ?? [];
      const href = attributes[attributes.indexOf('href') + 1];
      if (node.nodeName === 'A' && attributes.includes('share-action') && href) shareTargets.push(new URL(href));
      return false;
    });
    expect(shareTargets.map(url => url.hostname)).toEqual(['twitter.com', 'wa.me', 'www.facebook.com', '']);
    expect(shareTargets[0]?.searchParams.get('url')).toBe(invite);
    expect(shareTargets[1]?.searchParams.get('text')).toContain(invite);
    expect(shareTargets[2]?.searchParams.get('u')).toBe(invite);
    expect(shareTargets[3]?.searchParams.get('body')).toContain(invite);
    const clipboard = await context.newCDPSession(host);
    try {
      const isolatedWorlds: number[] = [];
      clipboard.on('Runtime.executionContextCreated', ({ context: world }) => {
        if (world.auxData?.type === 'isolated') isolatedWorlds.push(world.id);
      });
      await clipboard.send('Runtime.enable');
      let extensionWorld: number | undefined;
      for (const contextId of isolatedWorlds) {
        const { result } = await clipboard.send('Runtime.evaluate', {
          contextId, expression: 'Boolean(globalThis.chrome?.runtime?.id)', returnByValue: true,
        });
        if (result.value) { extensionWorld = contextId; break; }
      }
      expect(extensionWorld).toBeDefined();
      await clipboard.send('Runtime.evaluate', { contextId: extensionWorld, expression:
        'Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { globalThis.testInviteClipboard = value; } } })',
      });
      const copied = () => shadowNode(host, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Copy')
        && node.attributes?.[node.attributes.indexOf('data-copied') + 1] === 'true');
      await extensionButton(host, 'Copy');
      await expect.poll(copied).toBeTruthy();
      const { result } = await clipboard.send('Runtime.evaluate', {
        contextId: extensionWorld, expression: 'globalThis.testInviteClipboard', returnByValue: true,
      });
      expect(result.value).toBe(invite);
      await expect.poll(copied).toBeUndefined();
    } finally { await clipboard.detach(); }
    await host.keyboard.press('Escape');
    await expect.poll(() => shadowNode(host, node => node.attributes?.includes('room-tool-sheet') === true)).toBeUndefined();
    const guest = await joinGuest(context, invite);
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
    await host.keyboard.type('Ready to watch');
    await extensionButton(host, 'Send');
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'SPAN' && !!hasText(node, 'Ready to watch'))).toBeTruthy();
    await extensionButton(guest, 'Play room');
    const paused = (page: Page) => page.locator('video').evaluate(video => (video as HTMLVideoElement).paused);
    await expect.poll(() => paused(host)).toBe(false);
    await expect.poll(() => paused(guest)).toBe(false);
    await guest.locator('#movie_player').evaluate(player => player.classList.add('ad-showing'));
    await expect.poll(() => paused(host)).toBe(true);
    expect(await paused(guest)).toBe(false);
    await guest.locator('#movie_player').evaluate(player => player.classList.remove('ad-showing'));
    await expect.poll(() => paused(host)).toBe(false);
    await guest.locator('video').evaluate(video => (video as HTMLVideoElement).pause());
    await expect.poll(() => paused(host)).toBe(true);
    await guest.locator('video').evaluate(video => { (video as HTMLVideoElement).currentTime = 7; });
    await expect.poll(() => host.locator('video').evaluate(video => (video as HTMLVideoElement).currentTime)).toBeCloseTo(7, 0);
    await expect.poll(() => shadowNode(host, node => !!node.children?.some(child =>
      /^Host \(2\) moved playback from 0:0\d to 0:07\.$/.test(child.nodeValue ?? '')))).toBeTruthy();
    await host.locator('video').evaluate(video => { (video as HTMLVideoElement).currentTime = 2; });
    await expect.poll(() => guest.locator('video').evaluate(video => (video as HTMLVideoElement).currentTime)).toBeCloseTo(2, 0);
    await guest.reload();
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();
    await host.bringToFront();
    await host.getByRole('button', { name: 'Fullscreen' }).click();
    await expect.poll(() => host.evaluate(() => document.fullscreenElement?.id)).toBe('movie_player');
    await expect(host.locator('[data-watch-room-panel]')).toBeHidden();
    await expect(host.locator('ytd-app')).toHaveCSS('contain', 'none');
    await host.evaluate(() => document.exitFullscreen());
    await expect(host.locator('[data-watch-room-panel]')).toBeVisible();
    const next = 'https://www.youtube.com/watch?v=abcdefghijk';
    await host.goto(next);
    await expect(guest).toHaveURL(next);
    expect(errors).toEqual([]);
  } finally { await extension.close(); }
});

test('switching between all three synchronization modes changes room playback', async () => {
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, await readInvite(host));
    await guest.locator('#movie_player').evaluate(player => player.classList.add('ad-showing'));
    await extensionButton(host, 'Participants');
    await expect.poll(() => shadowNode(host, node => !!hasText(node, 'Advertisement'))).toBeTruthy();
    await extensionButton(host, 'Close');
    await extensionButton(host, 'Play room');
    const paused = () => host.locator('video').evaluate(video => (video as HTMLVideoElement).paused);
    const waiting = () => shadowNode(host, node => hasText(node, 'Waiting for participants') === true);
    await expect.poll(waiting).toBeTruthy();
    expect(await paused()).toBe(true);

    async function selectMode(mode: SyncMode) {
      await extensionButton(host, 'Room settings');
      const dialog = await host.context().newCDPSession(host);
      try {
        const { root } = await dialog.send('DOM.getDocument', { depth: -1, pierce: true });
        const findMode = (node: Node): number | undefined => {
          if (node.nodeName === 'SELECT' && node.children?.some(item => item.attributes?.includes('continuous'))) return node.nodeId;
          for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
            const found = findMode(child);
            if (found) return found;
          }
        };
        const nodeId = findMode(root);
        expect(nodeId).toBeDefined();
        const { object } = await dialog.send('DOM.resolveNode', { nodeId });
        await dialog.send('Runtime.callFunctionOn', {
          objectId: object.objectId,
          arguments: [{ value: mode }],
          functionDeclaration: 'function(mode) { this.value = mode; this.dispatchEvent(new Event("change", { bubbles: true })); }',
        });
      } finally { await dialog.detach(); }
      await extensionButton(host, 'Close');
    }

    await selectMode('adaptive');
    await expect.poll(paused).toBe(false);
    await selectMode('strict');
    await expect.poll(waiting).toBeTruthy();
    await expect.poll(paused).toBe(true);
    await selectMode('continuous');
    await expect.poll(paused).toBe(false);
    await extensionButton(host, 'Pause room');
    await expect.poll(paused).toBe(true);
    await extensionButton(host, 'Participants');
    await expect.poll(() => shadowNode(host, node => !!hasText(node, 'Advertisement'))).toBeTruthy();
    await guest.locator('#movie_player').evaluate(player => player.classList.remove('ad-showing'));
    await expect.poll(() => shadowNode(host, node => !!hasText(node, 'Advertisement'))).toBeUndefined();
    expect(await paused()).toBe(true);
  } finally { await close(); }
});

test('a room profile updates for another participant and becomes the global profile', async () => {
  const owner = await setup();
  const visitor = await setup();
  try {
    await Promise.all([fixture(owner.context), fixture(visitor.context)]);
    await Promise.all([configureHost(owner.context, owner.options), configureHost(visitor.context, visitor.options)]);
    const host = await owner.context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(visitor.context, await readInvite(host));
    await extensionButton(host, 'Room settings');
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && node.attributes?.includes('room-profile-name') === true, 'Display name');
    await host.keyboard.press('ControlOrMeta+a');
    await host.keyboard.type('Cinema Scout');
    await clickShadowElement(host, node => node.nodeName === 'LABEL'
      && node.attributes?.includes('Quby with popcorn') === true, 'Quby with popcorn avatar');
    await extensionButton(host, 'Save profile');
    await expect.poll(() => shadowNode(host, node => !!hasText(node, 'Profile saved.'))).toBeTruthy();
    await extensionButton(guest, 'Participants');
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'STRONG' && !!hasText(node, 'Cinema Scout'))).toBeTruthy();
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'IMG'
      && node.attributes?.some(attribute => attribute.endsWith('/avatars/quby_popcorn.webp')) === true)).toBeTruthy();
    await extensionButton(guest, 'Close');
    await extensionButton(host, 'Close');
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
    await host.keyboard.type('Popcorn is ready');
    await host.keyboard.press('Enter');
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'LI' && node.attributes?.includes('chat') === true
      && node.children?.some(child => child.attributes?.includes('avatar')
        && child.children?.some(image => image.attributes?.some(attribute => attribute.endsWith('/avatars/quby_popcorn.webp')))) === true)).toBeTruthy();
    const settings = await owner.context.newPage();
    await settings.goto(owner.options);
    await expect(settings.getByLabel('Display name')).toHaveValue('Cinema Scout');
    await settings.close();
    const nextRoom = await owner.context.newPage();
    await nextRoom.goto(VIDEO);
    await extensionButton(nextRoom, 'Wogether');
    await extensionButton(nextRoom, 'Participants');
    await expect.poll(() => shadowNode(nextRoom, node => node.nodeName === 'STRONG' && !!hasText(node, 'Cinema Scout (you)'))).toBeTruthy();
    await expect.poll(() => shadowNode(nextRoom, node => node.nodeName === 'IMG'
      && node.attributes?.some(attribute => attribute.endsWith('/avatars/quby_popcorn.webp')) === true)).toBeTruthy();
  } finally {
    await Promise.all([owner.close(), visitor.close()]);
  }
});

test('the chat names a participant who leaves or disconnects in the viewer’s language', async () => {
  const owner = await setup();
  const visitor = await setup();
  try {
    await Promise.all([fixture(owner.context), fixture(visitor.context)]);
    await Promise.all([configureHost(owner.context, owner.options), configureHost(visitor.context, visitor.options, 'Deniz')]);
    const host = await owner.context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const invite = await readInvite(host);
    const leaving = await joinGuest(visitor.context, invite);
    await owner.worker.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      await chrome.storage.local.set({ language: 'tr' });
    });
    const departures = async () => {
      let count = 0;
      await shadowNode(host, node => {
        if (node.nodeName === 'SPAN' && hasText(node, 'Deniz odadan ayrıldı.')) count++;
        return false;
      });
      return count;
    };
    await extensionButton(leaving, 'Room settings');
    await extensionButton(leaving, 'Leave room');
    await expect.poll(departures).toBe(1);

    const disconnected = await joinGuest(visitor.context, invite);
    await disconnected.close();
    await expect.poll(departures, { timeout: 8000 }).toBe(2);
  } finally {
    await Promise.all([owner.close(), visitor.close()]);
  }
});

test('measures steady playback renderer work', async () => {
  test.skip(process.env.WATCH_BROWSER_BENCH !== '1', 'Run the optional browser benchmark explicitly.');
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Play room');
    await expect.poll(() => host.locator('video').evaluate(video => (video as HTMLVideoElement).paused)).toBe(false);
    const cdp = await context.newCDPSession(host);
    try {
      await cdp.send('Performance.enable');
      const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
      const first = await read();
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const last = await read();
      const milliseconds = (key: string) => Math.round(((last[key] ?? 0) - (first[key] ?? 0)) * 1000);
      process.stdout.write(JSON.stringify({ elapsedMs: milliseconds('Timestamp'), tasksMs: milliseconds('TaskDuration'),
        scriptMs: milliseconds('ScriptDuration'), jsHeapBytes: Math.round(last.JSHeapUsedSize ?? 0) }) + '\n');
    } finally { await cdp.detach(); }
  } finally { await close(); }
});

test('typing in the room chat keeps its caret through player focus changes and panel reattachment', async () => {
  const extension = await setup();
  const { context, options } = extension;
  try {
    const hotkeys = `<script>
      window.pageKeys = [];
      const hotkey = event => {
        window.pageKeys.push(event.type + ':' + event.key);
        if (event.type !== 'keydown') return;
        const video = document.querySelector('video');
        if (event.key === ' ' || event.key === 'Enter' || event.key === 'k') {
          event.preventDefault();
          if (video.paused) video.play(); else video.pause();
        }
        if (event.key === 'f') document.getElementById('movie_player').requestFullscreen();
      };
      for (const type of ['keydown', 'keypress', 'keyup']) {
        window.addEventListener(type, hotkey, true);
        document.addEventListener(type, hotkey, true);
      }
    </script>`;
    await context.route('https://www.youtube.com/**', route => route.fulfill({
      contentType: 'text/html', body: FIXTURE.replace('<!doctype html>', `<!doctype html>${hotkeys}`),
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Play room');
    const paused = () => host.locator('video').evaluate(video => (video as HTMLVideoElement).paused);
    await expect.poll(paused).toBe(false);
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
    await host.keyboard.type('funfilm');
    for (let offset = 0; offset < 4; offset++) await host.keyboard.press('ArrowLeft');
    await host.locator('#movie_player').evaluate(player => {
      const control = document.createElement('button');
      player.append(control);
      control.focus();
      control.remove();
      document.querySelector('[data-watch-room-panel]')?.remove();
    });
    await host.keyboard.press('Space');
    await host.keyboard.press('Enter');
    await expect.poll(async () => {
      let body: string | undefined;
      await shadowNode(host, node => {
        if (node.attributes?.includes('chat-bubble')) body = node.children?.find(child => child.nodeName === 'SPAN')?.children?.[0]?.nodeValue;
        return body !== undefined;
      });
      return body;
    }).toBe('fun film');
    expect(await host.evaluate(() => (window as typeof window & { pageKeys: string[] }).pageKeys)).toEqual([]);
    expect(await host.evaluate(() => document.fullscreenElement)).toBeNull();
    expect(await paused()).toBe(false);
    await host.locator('#movie_player').click();
    await host.keyboard.press('k');
    await expect.poll(paused).toBe(true);
  } finally { await extension.close(); }
});

test('the stale playback warning closes while the room remains usable', async () => {
  const { context, options, worker, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await worker.evaluate(() => {
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string') {
          const frame = JSON.parse(data);
          if (frame.command?.type === 'play') {
            WebSocket.prototype.send = send;
            frame.command.revision += 1;
            data = JSON.stringify(frame);
          }
        }
        return send.call(this, data);
      };
    });
    await extensionButton(host, 'Play room');
    const notice = () => shadowNode(host, node => node.nodeName === 'P'
      && !!hasText(node, 'Playback changed before your command arrived. The room was refreshed.'));
    await expect.poll(notice).toBeTruthy();
    await extensionButton(host, 'Close');
    await expect.poll(notice).toBeUndefined();
    await extensionButton(host, 'Play room');
    await expect.poll(() => host.locator('video').evaluate(video => (video as HTMLVideoElement).paused)).toBe(false);
    expect(await notice()).toBeUndefined();
  } finally { await close(); }
});

test('the room sidebar and YouTube stay aligned through viewport changes', async () => {
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    const sidebar = host.locator('[data-watch-room-panel]');
    await expect(sidebar).toBeVisible();
    for (const width of [1280, 485]) {
      await host.setViewportSize({ width, height: 720 });
      const bounds = await sidebar.evaluate(panel => {
        const { left, top, right, bottom, width } = panel.getBoundingClientRect();
        const appRight = document.querySelector('ytd-app')!.getBoundingClientRect().right;
        return { left, top, right, bottom, width, appRight };
      });
      expect(bounds).toMatchObject({ top: 0, right: width, bottom: 720 });
      expect(bounds.width).toBeGreaterThan(0);
      expect(bounds.width).toBeLessThanOrEqual(width * 0.44);
      expect(bounds.appRight).toBeLessThanOrEqual(bounds.left);
    }
  } finally { await close(); }
});

test('diagnostics and participants open from icons beside settings and disappear when closed', async () => {
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    const settings = await context.newPage();
    await settings.goto(options);
    await settings.getByLabel('Server address').fill(BACKEND);
    await settings.getByLabel('Show connection diagnostics inside rooms').check();
    await settings.getByRole('button', { name: 'Verify and save' }).click();
    await expect(settings.getByRole('status')).toHaveText('Server verified. Settings saved.');
    await settings.close();
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    const modal = (name: string) => () => shadowNode(host, node =>
      node.nodeName === 'DIALOG' && node.attributes?.includes(`room-${name}-dialog`) === true);
    const latency = (node: Node) => node.nodeName === 'DT' && !!hasText(node, 'Server latency');
    const people = (node: Node) => node.nodeName === 'UL' && node.attributes?.includes('people') === true;
    await host.setViewportSize({ width: 420, height: 620 });
    await expect.poll(() => shadowNode(host, node => node.attributes?.includes('toolbar') === true
      && node.children?.slice(-3).every((child, index) =>
        hasLabel(child, ['Room settings', 'Diagnostics', 'Participants'][index]!)) === true)).toBeTruthy();
    expect(await modal('diagnostics')()).toBeUndefined();
    expect(await modal('participants')()).toBeUndefined();

    await extensionButton(host, 'Diagnostics');
    await expect.poll(modal('diagnostics')).toBeTruthy();
    await expect.poll(() => shadowNode(host, latency)).toBeTruthy();
    await host.keyboard.press('Escape');
    await expect.poll(modal('diagnostics')).toBeUndefined();
    expect(await shadowNode(host, latency)).toBeUndefined();
    await host.keyboard.press('Enter');
    await expect.poll(modal('diagnostics')).toBeTruthy();
    await extensionButton(host, 'Close');

    await extensionButton(host, 'Participants');
    await expect.poll(modal('participants')).toBeTruthy();
    expect(await shadowNode(host, node => node.nodeName === 'H3' && !!hasText(node, 'Participants (1)'))).toBeTruthy();
    await expect.poll(() => shadowNode(host, people)).toBeTruthy();
    await extensionButton(host, 'Close');
    await expect.poll(modal('participants')).toBeUndefined();
    expect(await shadowNode(host, people)).toBeUndefined();
  } finally { await close(); }
});

test('the room header shows an SVG connection signal and keeps playback labels', async () => {
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    const status = (text: string) => shadowNode(host, node =>
      node.attributes?.includes('room-status') === true
      && node.children?.some(child => child.attributes?.includes('status') && hasText(child, text)) === true);
    await expect.poll(() => status('Paused')).toBeTruthy();
    await expect.poll(() => shadowNode(host, node => node.attributes?.includes('room-signal') === true
      && hasLabel(node, 'Good connection') && node.children?.some(child => child.nodeName.toLowerCase() === 'svg') === true)).toBeTruthy();
    await extensionButton(host, 'Play room');
    await expect.poll(() => status('Playing')).toBeTruthy();
    await extensionButton(host, 'Pause room');
    await expect.poll(() => status('Paused')).toBeTruthy();
  } finally { await close(); }
});

test('an update restores the room script in open video tabs without duplicating it', async () => {
  const { context, options, worker, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const page = await context.newPage();
    await page.goto(VIDEO);
    await expect.poll(() => shadowNode(page, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Wogether'))).toBeTruthy();
    await page.locator('[data-watch-room-panel]').evaluate(panel => panel.setAttribute('data-previous-copy', ''));
    // Playwright cannot reload a command-line extension, so inject the room script as the updated background does.
    await worker.evaluate(async url => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      const [tab] = await chrome.tabs.query({ url });
      await chrome.scripting.executeScript({ target: { tabId: tab!.id! }, files: ['/content-scripts/watch.js'] });
    }, VIDEO);
    await expect(page.locator('[data-watch-room-panel][data-previous-copy]')).toHaveCount(0);
    await expect(page.locator('[data-watch-room-panel]')).toHaveCount(1);
    await expect.poll(() => page.locator('#top-level-buttons-computed > span').count()).toBe(1);
    await extensionButton(page, 'Wogether');
    await expect.poll(() => shadowNode(page, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();
  } finally { await close(); }
});

test('an expired invitation displays the room error with a manual retry', async () => {
  const { context, options, worker, close } = await setup();
  try {
    await expect.poll(() => worker.evaluate(origin => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      return chrome.permissions.contains({ origins: [`${origin}/*`] });
    }, BACKEND)).toBe(true);
    await configureHost(context, options);
    const guest = await context.newPage();
    await guest.goto(`${BACKEND}/join#${'0'.repeat(64)}`, { waitUntil: 'commit' });
    await expect(guest).toHaveURL(options);
    await expect(guest.getByRole('status')).toHaveText('This room or invitation has expired.');
    await expect(guest.getByRole('button', { name: 'Join room' })).toBeEnabled();
  } finally { await close(); }
});

test('a fresh install opens the server setup from an invite without host access', async () => {
  const { context, options, worker, close } = await setup(false);
  try {
    await expect.poll(() => worker.evaluate(() => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      return chrome.webNavigation.onCommitted.hasListeners();
    })).toBe(true);
    const guest = await context.newPage();
    await guest.goto(`${BACKEND}/join#${'0'.repeat(64)}`, { waitUntil: 'commit' });
    await expect(guest).toHaveURL(options);
    await expect(guest.getByLabel('Server address')).toHaveValue(BACKEND);
    await expect(guest.getByRole('button', { name: 'Verify and save' })).toBeEnabled();
    await expect(guest.getByRole('button', { name: 'Join room' })).toHaveCount(0);
    const allowed = await worker.evaluate(origin => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      return chrome.permissions.contains({ origins: [`${origin}/*`] });
    }, BACKEND);
    expect(allowed).toBe(false);
  } finally { await close(); }
});

test('first-time server setup keeps the Netflix invitation and saves access for later links', async () => {
  const hostExtension = await setup();
  try {
    const guestExtension = await setup();
    try {
      const netflix = 'https://www.netflix.com/watch/80057281';
      for (const context of [hostExtension.context, guestExtension.context]) {
        await context.route(netflix, route => route.fulfill({ contentType: 'text/html', body: '<main data-uia="player"></main>' }));
      }
      await configureHost(hostExtension.context, hostExtension.options);
      const host = await hostExtension.context.newPage();
      await host.goto(netflix);
      await expect(host.locator('body > .player-watch-corner')).toHaveCSS('position', 'fixed');
      await extensionButton(host, 'Wogether');
      await extensionButton(host, 'Invite');
      const invite = await readInvite(host);

      const guest = await guestExtension.context.newPage();
      await guest.goto(invite, { waitUntil: 'commit' });
      await expect(guest).toHaveURL(guestExtension.options);
      await expect(guest.getByLabel('Server address')).toHaveValue(BACKEND);
      await guest.getByRole('button', { name: 'Verify and save' }).click();
      await expect(guest).toHaveURL(netflix);
      await expect(guest.locator('[data-watch-room-panel]')).toBeVisible();

      const next = await guestExtension.context.newPage();
      await next.goto(invite, { waitUntil: 'commit' });
      await expect(next).toHaveURL(netflix);
      await expect(next.locator('[data-watch-room-panel]')).toBeVisible();
    } finally { await guestExtension.close(); }
  } finally { await hostExtension.close(); }
});

test('two room members see emoji rain, scheduled breaks, notes, the planner cancellation, and a language change', async () => {
  const { context, options, worker, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, await readInvite(host));

    const clicks = 5;
    await extensionButton(guest, 'Confetti', clicks);
    const emojiPositions = async (page: Page) => {
      const positions: string[] = [];
      await shadowNode(page, node => {
        const attributes = node.attributes ?? [];
        if (attributes.includes('floating-emoji') && hasText(node, '🎉')) {
          positions.push(attributes[attributes.indexOf('style') + 1] ?? '');
        }
        return false;
      });
      return [positions.length, new Set(positions).size];
    };
    await expect.poll(() => Promise.all([emojiPositions(host), emojiPositions(guest)]))
      .toEqual([[clicks, clicks], [clicks, clicks]]);
    const favorites = async (page: Page) => {
      const emojis: string[] = [];
      await shadowNode(page, node => {
        if (node.nodeName === 'DIV' && node.attributes?.includes('reactions')) {
          for (const button of node.children ?? []) {
            const text = button.children?.find(child => child.nodeName === '#text')?.nodeValue;
            if (button.nodeName === 'BUTTON' && text) emojis.push(text);
          }
        }
        return false;
      });
      return emojis;
    };
    await expect.poll(() => favorites(guest)).toEqual(['❤️', '😂', '🔥', '👏', '🎉']);
    await extensionButton(guest, 'More emojis');
    await clickShadowElement(guest, node => node.nodeName === 'BUTTON' && !!hasText(node, '🍿'), 'Popcorn', 2);
    await expect.poll(() => shadowNode(host, node => node.attributes?.includes('floating-emoji') === true && !!hasText(node, '🍿')))
      .toBeTruthy();
    await extensionButton(guest, 'More emojis');
    await expect.poll(() => favorites(guest)).toEqual(['🎉', '🍿', '❤️', '😂', '🔥']);

    await extensionButton(guest, 'Take a break');
    await extensionButton(guest, 'In 10 min');
    await clickShadowElement(guest, node => node.nodeName === 'INPUT' && node.attributes?.includes('break-note') === true, 'Break details');
    await guest.keyboard.type('Tea and snacks');
    await extensionButton(guest, 'Schedule break');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'SPAN'
      && node.children?.some(child => child.nodeValue.includes('scheduled a break in 10 min.')) === true)).toBeTruthy();
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'P' && !!hasText(node, 'Tea and snacks'))).toBeTruthy();
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'P' && !!hasText(node, 'Tea and snacks'))).toBeTruthy();
    await extensionButton(guest, 'Cancel break');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'SPAN' && !!hasText(node, 'The break was cancelled.'))).toBeTruthy();

    await extensionButton(host, 'Play room');
    const paused = (page: Page) => page.locator('video').evaluate(video => (video as HTMLVideoElement).paused);
    await expect.poll(() => paused(host)).toBe(false);
    await expect.poll(() => paused(guest)).toBe(false);
    await extensionButton(host, 'Take a break');
    await extensionButton(host, 'Start break');
    await expect.poll(() => paused(host)).toBe(true);
    await expect.poll(() => paused(guest)).toBe(true);
    const settingsDialog = (node: Node) => node.nodeName === 'DIALOG' && !!node.attributes?.includes('room-settings-dialog');
    await extensionButton(host, 'Room settings');
    await expect.poll(() => shadowNode(host, settingsDialog)).toBeTruthy();
    await extensionButton(host, 'Close');
    await expect.poll(() => shadowNode(host, settingsDialog)).toBeUndefined();
    await extensionButton(host, 'Break’s over');
    await expect.poll(() => paused(host)).toBe(false);
    await expect.poll(() => paused(guest)).toBe(false);

    await worker.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      await chrome.storage.local.set({ language: 'de' });
    });
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Raumeinstellungen'))).toBeTruthy();
  } finally { await close(); }
});

test('two watch room members exchange audio and video until their room access ends', async () => {
  test.skip(!process.env.WATCH_CALL_URL, 'Requires a LiveKit test server');
  test.setTimeout(60_000);
  const { context, options, close } = await setup(true, true);
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, await readInvite(host));

    async function openCall(page: Page) {
      await expect.poll(() => shadowNode(page, node => {
        if (node.nodeName !== 'DIV' || !node.attributes?.includes('composer-actions')) return false;
        const [send, anchor] = node.children ?? [];
        const call = anchor?.children?.[0];
        return send?.nodeName === 'BUTTON' && hasLabel(send, 'Send')
          && anchor?.attributes?.includes('call-tooltip') === true && anchor.children?.length === 1
          && send.children?.length === 1 && send.children[0]?.nodeName.toLowerCase() === 'svg'
          && call?.nodeName === 'BUTTON' && hasLabel(call, 'Voice and video')
          && call.children?.length === 1 && call.children[0]?.nodeName.toLowerCase() === 'svg';
      })).toBeTruthy();
      const opened = context.waitForEvent('page');
      await extensionButton(page, 'Voice and video');
      const call = await opened;
      await expect(call.getByRole('status')).toHaveText('Join the call to turn on your microphone or camera.');
      for (const name of ['Microphone', 'Camera']) {
        const control = call.getByRole('button', { name });
        await expect(control).toBeDisabled();
        await expect(control.locator('svg')).toBeVisible();
      }
      await call.getByRole('button', { name: 'Join call' }).click();
      await expect(call.getByRole('status')).toHaveText('Connected to the room call', { timeout: 12_000 });
      await expect(call.getByRole('button', { name: 'Microphone' })).toHaveAttribute('aria-pressed', 'false');
      await expect(call.getByRole('button', { name: 'Camera' })).toHaveAttribute('aria-pressed', 'false');
      return call;
    }

    const hostCall = await openCall(host);
    const guestCall = await openCall(guest);
    const mic = hostCall.getByRole('button', { name: 'Microphone' });
    const camera = hostCall.getByRole('button', { name: 'Camera' });
    await mic.click();
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await camera.click();
    await expect(camera).toHaveAttribute('aria-pressed', 'true');
    const remoteVideo = guestCall.locator('video[data-local=false]');
    await expect(remoteVideo).toBeVisible();
    await expect.poll(() => remoteVideo.evaluate(video => (video as HTMLVideoElement).videoWidth)).toBeGreaterThan(0);
    await expect.poll(() => guestCall.locator('audio').evaluate(audio => {
      const player = audio as HTMLAudioElement;
      const stream = player.srcObject as MediaStream | null;
      return !player.paused && stream?.getAudioTracks().some(track => track.readyState === 'live' && !track.muted);
    })).toBe(true);

    await hostCall.getByText('Audio and video devices', { exact: true }).click();
    const cameraDevice = hostCall.getByRole('combobox', { name: 'Camera' });
    await expect.poll(() => cameraDevice.locator('option').count()).toBeGreaterThan(1);
    await cameraDevice.selectOption({ index: 1 });
    await expect(cameraDevice).toBeEnabled();
    await cameraDevice.selectOption('');
    await expect(cameraDevice).toBeEnabled();
    await expect(hostCall.getByRole('alert')).toHaveCount(0);

    await camera.click();
    await expect(remoteVideo).toHaveCount(0);
    await mic.click();
    await expect(guestCall.locator('audio')).toHaveCount(0);

    await guestCall.getByRole('button', { name: 'Camera' }).click();
    const guestVideo = hostCall.locator('video[data-local=false]');
    await expect(guestVideo).toBeVisible();
    await guest.reload();
    await extensionButton(guest, 'Voice and video');
    await expect(guestCall.getByRole('status')).toHaveText('Connected to the room call');
    await expect(guestVideo).toBeVisible();

    await extensionButton(host, 'Participants');
    await extensionButton(host, 'Remove');
    await expect(guestCall.getByRole('status')).toHaveText('This call window is no longer connected to the watch room.');
    await expect(guestVideo).toHaveCount(0);
  } finally { await close(); }
});

test('Netflix chooses the capability-checked page player on a controlled watch page', async () => {
  const { context, options, worker, close } = await setup();
  const netflix = 'https://www.netflix.com/watch/80057281';
  try {
    await context.route('https://www.netflix.com/browse?*', route => route.fulfill({
      contentType: 'text/html',
      body: `<section role="dialog" aria-modal="true" data-uia="modal-motion-container-DETAIL_MODAL" class="previewModal--container detail-modal">
      <div data-uia="mini-modal-controls" class="actions" style="display:flex;gap:8px">
      <a data-uia="play-button" href="/watch/80057281"><button type="button" style="width:106px;height:40px;border-radius:4px">Oynat</button></a>
      <div><button data-uia="add-to-my-list" aria-label="Listem">+</button></div></div>
      <div class="previewModal--details" style="height: 1600px">Episodes and details</div></section>`,
    }));
    await context.route('https://www.netflix.com/watch/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>[hidden]{display:none!important} body{margin:0} main{position:fixed;inset:0;width:100vw}
      [data-uia="video-canvas"]{position:relative;height:100%;overflow:hidden}
      video{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%)}
      [data-uia="controls-standard"]{position:absolute;inset:0;z-index:1;pointer-events:none}
      #player-top-actions{position:absolute;top:18px;right:20px;display:flex;flex-wrap:wrap;width:92px;gap:8px;pointer-events:auto;transition:opacity 100ms linear}
      #player-top-actions.hover-only{opacity:0!important;transition:none}
      #player-top-actions.hover-only:hover{opacity:1!important}
      #flag{display:flex;overflow:hidden;width:42px}
      #player-top-actions button{width:42px;height:42px;opacity:.7;background:transparent;border:0}</style>
      <div id="appMountPoint"><main data-uia="player"><div data-uia="controls-standard">
      <div id="player-top-actions"><span id="flag"><button data-uia="player-report-problem-button" aria-label="Sorun bildir"
      onclick="document.body.dataset.reportOpened='true'">⚐</button></span><button aria-label="Feedback">✓</button></div>
      </div><div data-uia="video-canvas">
      <video style="width:100vw;height:70vh" muted preload="auto" src="${silentMedia()}"></video></div></main></div>
      <script>
        const video = document.querySelector('video');
        const player = {
          getDuration: () => video.duration * 1000,
          play: () => { document.body.dataset.played = 'native'; return video.play(); },
          pause: () => video.pause(),
          seek: time => { video.currentTime = time / 1000; }
        };
        window.netflix = { appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: {
          getAllPlayerSessionIds: () => ['watch-fixture'], getVideoPlayerBySessionId: () => player
        } }) } } } };
      </script>`,
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto('https://www.netflix.com/browse?jbv=81696435');
    const original = await host.locator('.actions a button').boundingBox();
    const control = host.locator('.actions a + span.match-play');
    await expect(control).toBeVisible();
    expect(await control.boundingBox()).toMatchObject({ width: original!.width, height: original!.height });
    await expect(control).toHaveCSS('--watch-control-border-radius', '4px');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Wogether'))).toBeTruthy();
    await expect(host.locator('.previewModal--container > span')).toHaveCount(0);
    await extensionButton(host, 'Wogether');
    await expect(host).toHaveURL(netflix);
    await extensionButton(host, 'Play room');
    const panel = host.locator('[data-watch-room-panel]');
    const video = host.locator('video');
    const player = host.locator('[data-uia="player"]');
    const playerControl = host.locator('[data-uia="controls-standard"] > .player-watch-anchored');
    const flag = host.locator('#flag button');
    const controls = host.locator('#player-top-actions');
    await expect(playerControl).toBeVisible();
    await expect(playerControl).toHaveCSS('--watch-control-opacity', '0.7');
    const logoBounds = (await playerControl.boundingBox())!;
    const flagBounds = (await flag.boundingBox())!;
    const feedbackBounds = (await controls.getByRole('button', { name: 'Feedback' }).boundingBox())!;
    expect(logoBounds).toMatchObject({ width: 36, height: 36 });
    expect(flagBounds.y).toBe(feedbackBounds.y);
    expect(logoBounds.x + logoBounds.width).toBe(flagBounds.x - 6);
    expect(logoBounds.y + logoBounds.height / 2).toBe(flagBounds.y + flagBounds.height / 2);
    await controls.evaluate(row => row.style.opacity = '0');
    await expect(playerControl).toBeHidden();
    await expect(host.locator('.player-watch-corner')).toHaveCount(0);
    await controls.evaluate(row => row.style.opacity = '1');
    await expect(playerControl).toBeVisible();
    const overlay = host.locator('[data-uia="controls-standard"]');
    await overlay.evaluate(layer => layer.style.opacity = '0');
    await expect(playerControl).toBeHidden();
    await overlay.evaluate(layer => layer.style.opacity = '1');
    await expect(playerControl).toBeVisible();
    await flag.evaluate(button => button.setAttribute('hidden', ''));
    await expect(playerControl).toBeHidden();
    await flag.evaluate(button => button.removeAttribute('hidden'));
    await expect(playerControl).toBeVisible();
    await controls.evaluate(row => row.classList.add('hover-only'));
    await expect(playerControl).toBeHidden();
    await host.mouse.move(flagBounds.x + flagBounds.width / 2, flagBounds.y + flagBounds.height / 2);
    await expect(playerControl).toBeVisible();
    await host.mouse.move(0, 150);
    await expect(playerControl).toBeHidden();
    await controls.evaluate(row => row.classList.remove('hover-only'));
    await expect(playerControl).toBeVisible();
    await expect(host.locator('.player-watch')).toHaveCount(1);
    await flag.click();
    await expect(host.locator('body')).toHaveAttribute('data-report-opened', 'true');
    await expect(panel).toBeVisible();
    const expanded = (await panel.boundingBox())!;
    expect(expanded.y).toBe(0);
    expect(expanded.x + expanded.width).toBe(await host.evaluate(() => innerWidth));
    expect((await player.boundingBox())!.width).toBe(expanded.x);
    expect(await video.boundingBox()).toEqual({ x: 0, y: 0, width: expanded.x, height: expanded.height });
    await expect(video).toHaveCSS('object-fit', 'contain');
    expect((await host.locator('#appMountPoint').boundingBox())!.height).toBe(expanded.height);
    expect(await video.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === element;
    })).toBe(true);
    await clickShadowElement(host, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Collapse room')
      && node.children?.some(child => child.nodeName === 'IMG') === true, 'Collapse room from the player');
    await expect(panel).toBeHidden();
    expect((await player.boundingBox())!.width).toBe(await host.evaluate(() => innerWidth));
    // The anchored control follows the flag on the next animation frame after the player resizes.
    await expect.poll(async () => {
      const [logo, report] = await Promise.all([playerControl.boundingBox(), flag.boundingBox()]);
      return logo && report ? report.x - (logo.x + logo.width) : Infinity;
    }).toBeCloseTo(6, 0);
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Expand room'))).toBeTruthy();
    await playerControl.click();
    await expect(panel).toBeVisible();
    await clickShadowElement(host, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Collapse room')
      && node.children?.some(child => child.nodeName === 'IMG') !== true, 'Collapse room from the panel');
    const toggled = await worker.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return chrome.tabs.sendMessage(tab!.id!, 'toggle-room-panel');
    });
    expect(toggled).toBe(true);
    await expect(panel).toBeVisible();
    expect(await video.boundingBox()).toEqual({ x: 0, y: 0, width: expanded.x, height: expanded.height });
    await expect(host.locator('body')).toHaveAttribute('data-played', 'native');
    await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).paused)).toBe(false);

    await flag.evaluate(button => button.remove());
    await expect(host.locator('.player-watch')).toHaveCount(0);
    await host.locator('#flag').evaluate(wrapper => {
      const flag = document.createElement('button');
      flag.textContent = '⚐';
      wrapper.append(flag);
    });
    await expect(playerControl).toBeVisible();
    await expect(host.locator('.player-watch')).toHaveCount(1);

    await extensionButton(host, 'Invite');
    const guest = await context.newPage();
    await guest.goto(await readInvite(host), { waitUntil: 'commit' });
    await expect(guest).toHaveURL(netflix);
    await expect(guest.locator('[data-watch-room-panel]')).toBeVisible();
  } finally { await close(); }
});

test('Netflix playback and controls stay beside the room when the player is rebuilt', async () => {
  const { context, options, close } = await setup();
  const watch = 'https://www.netflix.com/watch/80057281';
  try {
    await context.route(watch, route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>
        body{margin:0}
        [data-uia="player"],[data-uia="controls-standard"]{position:fixed;top:0;right:0;width:100vw;height:100vh;transition:width .4s}
        [data-uia="video-canvas"]{position:absolute;inset:0}
        [data-uia="controls-standard"]{pointer-events:none}
        video{position:absolute;left:50%;top:50%;width:100vw;height:100vh;transform:translate(-50%,-50%);transition:all .4s}
        button{position:absolute;top:20px;right:20px;width:40px;height:40px;pointer-events:auto}
      </style><div id="appMountPoint"><div class="watch-video"><main data-uia="player">
        <div data-uia="video-canvas"><video muted preload="auto" src="${silentMedia()}"></video></div>
        <div data-uia="controls-standard"><button data-uia="player-report-problem-button">Report a problem</button></div>
      </main></div></div>`,
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(watch);
    await extensionButton(host, 'Wogether');
    const panel = host.locator('[data-watch-room-panel]');
    await expect(panel).toBeVisible();
    const verifyLayout = (movePlayer: boolean) => panel.evaluate(async (sidebar, remount) => {
      let player = document.querySelector<HTMLElement>('[data-uia="player"]')!;
      let controls = player.querySelector<HTMLElement>('[data-uia="controls-standard"]')
        ?? document.querySelector<HTMLElement>('[data-uia="controls-standard"]')!;
      if (remount) {
        const replacement = player.cloneNode(true) as HTMLElement;
        controls = replacement.querySelector<HTMLElement>('[data-uia="controls-standard"]')!;
        controls.querySelector('.player-watch')?.remove();
        document.body.append(replacement, controls);
        replacement.tabIndex = -1;
        replacement.focus();
        player.remove();
        player = replacement;
        // The new video gets coordinates calculated against the full window.
        const video = player.querySelector('video')!;
        video.style.left = `${innerWidth / 2}px`;
      }
      const snapshots = [];
      const video = player.querySelector('video')!;
      for (let frame = 0; frame < 4; frame++) {
        const boundary = sidebar.getBoundingClientRect().left;
        snapshots.push({
          layers: [player, video, controls].map(element => {
            const { left, right } = element.getBoundingClientRect();
            return { left: Math.round(left), overlap: Math.round(right - boundary) };
          }),
          videoVisible: document.elementFromPoint(boundary / 2, innerHeight / 2) === video,
        });
        await new Promise(requestAnimationFrame);
      }
      return snapshots;
    }, movePlayer);
    const aligned = Array.from({ length: 4 }, () => ({
      layers: Array(3).fill({ left: 0, overlap: 0 }), videoVisible: true,
    }));
    expect(await verifyLayout(false)).toEqual(aligned);
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
    await host.keyboard.type('Film');
    expect(await verifyLayout(true)).toEqual(aligned);
    await host.keyboard.type(' night');
    await host.keyboard.press('Enter');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'SPAN' && !!hasText(node, 'Film night'))).toBeTruthy();
    await host.setViewportSize({ width: 820, height: 600 });
    expect(await verifyLayout(false)).toEqual(aligned);
    await expect(host.locator('body > [data-uia="controls-standard"] > .player-watch-anchored')).toBeVisible();
  } finally { await close(); }
});

test('Netflix compact preview puts an accessible icon immediately before My List', async () => {
  const { context, worker, close } = await setup();
  const episode = 'https://www.netflix.com/watch/81943183';
  try {
    await context.route('https://www.netflix.com/browse', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><a href="/title/81696435"><div id="preview-actions" style="display:flex;gap:8px">
      <div><button data-uia="play-button" onclick="event.preventDefault(); location.assign('/watch/81943183')">Oynat</button></div>
      <button>Existing control</button>
      <div id="my-list"><div><button data-uia="add-to-my-list" aria-label="Listem" style="width:40px;height:40px;border-radius:50%">+</button></div></div>
      </div></a>`,
    }));
    await context.route(episode, route => route.fulfill({ contentType: 'text/html', body: '<main data-uia="player"></main>' }));
    await worker.evaluate(async backend => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof browser };
      await chrome.storage.local.set({ preferences: { backend, name: 'Host', diagnostics: false } });
    }, BACKEND);
    const host = await context.newPage();
    await host.goto('https://www.netflix.com/browse');
    const placement = host.locator('#preview-actions > span.compact');
    await expect(placement).toBeVisible();
    await expect(host.locator('span.compact + #my-list')).toHaveCount(1);
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Wogether')
      && !hasText(node, 'Wogether'))).toBeTruthy();
    expect(await placement.boundingBox()).toMatchObject({ width: 40, height: 40 });
    await expect(placement).toHaveCSS('--watch-control-border-radius', '50%');
    await extensionButton(host, 'Wogether');
    await expect(host).toHaveURL(episode);
    await extensionButton(host, 'Invite');
  } finally { await close(); }
});

test('Netflix homepage adds a room button beside native Play and follows SPA playback', async () => {
  const { context, options, close } = await setup();
  try {
    await context.route('https://www.netflix.com/browse', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><div id="appMountPoint"><section data-uia="billboard">
      <div data-uia="billboard-actions" style="display:flex">
      <span id="play-wrapper"><button data-uia="play-video-button" style="width:116px;height:48px;border-radius:24px"
      onclick="history.pushState({}, '', '/watch/81661161')">Oynat</button></span>
      <button>Daha Fazla Bilgi</button></div></section></div>`,
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto('https://www.netflix.com/browse');
    const control = host.locator('[data-uia="billboard-actions"] > #play-wrapper + span.match-play');
    await expect(control).toBeVisible();
    expect(await control.boundingBox()).toMatchObject({ width: 116, height: 48 });
    await expect(control).toHaveCSS('--watch-control-border-radius', '24px');
    await extensionButton(host, 'Wogether');
    await expect(host).toHaveURL('https://www.netflix.com/watch/81661161');
    await extensionButton(host, 'Invite');
  } finally { await close(); }
});

test('Disney+ rooms follow the page player position instead of the video clock', async () => {
  const { context, options, close } = await setup();
  const disney = 'https://www.disneyplus.com/play/86e14fdb-3841-4282-ad38-07c8c4aab4b6';
  try {
    // Like Disney+, the video's own clock doesn't move with the title, and a seek fires no video events.
    await context.route('https://www.disneyplus.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><style>body{margin:0} dwp-player-everywhere{display:block}
      .layer{position:fixed;inset:0} #controls{position:absolute;left:0;right:0;bottom:20px;display:flex;justify-content:center}</style>
      <div id="root"><div data-testid="pbx-harness-theater" class="layer"></div></div>
      <div><dwp-player-everywhere><div class="pbx-player-surface"><div class="pbx-player-mount">
      <disney-web-player></disney-web-player></div></div></dwp-player-everywhere>
      <div class="layer"><div id="controls"><button>Pause</button></div></div></div>
      <script>
        // Disney+ sizes its player layer to the window in an inline style.
        document.querySelector('dwp-player-everywhere').style.cssText
          = \`position:fixed;top:0;left:0;width:\${innerWidth}px;height:\${innerHeight}px\`;
        customElements.define('disney-web-player', class extends HTMLElement {
          constructor() {
            super();
            this.attachShadow({ mode: 'open' }).innerHTML = '<video></video>'
              + '<video id="title" style="width:100%;height:70vh" muted preload="auto" src="${silentMedia()}"></video>';
            const video = this.shadowRoot.getElementById('title');
            let start = 0;
            this.mediaPlayer = {
              play: () => { document.body.dataset.played = 'api'; return video.play(); },
              pause: () => video.pause(),
              seek: time => { start = time - video.currentTime * 1000; document.body.dataset.seeked = 'api'; },
              timeline: { info: { programDurationMs: 7_200_000, get playheadPositionMs() { return start + video.currentTime * 1000; } } },
            };
          }
        });
      </script>`,
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    const errors: string[] = [];
    host.on('pageerror', error => errors.push(error.message));
    await host.goto(disney);
    await expect(host.locator('body > .player-watch-corner')).toHaveCSS('position', 'fixed');
    const player = (page: Page) => page.locator('disney-web-player');
    const position = (page: Page) => player(page).evaluate(node => (node as HTMLElement & {
      mediaPlayer: { timeline: { info: { playheadPositionMs: number } } } }).mediaPlayer.timeline.info.playheadPositionMs / 1000);
    const seek = (page: Page, seconds: number) => player(page).evaluate((node, time) =>
      (node as HTMLElement & { mediaPlayer: { seek(ms: number): void } }).mediaPlayer.seek(time), seconds * 1000);
    const paused = (page: Page) => player(page).evaluate(node => node.shadowRoot!.querySelector<HTMLVideoElement>('#title')!.paused);
    await expect.poll(() => player(host).evaluate(node => node.shadowRoot!.querySelector<HTMLVideoElement>('#title')!.readyState))
      .toBeGreaterThanOrEqual(3);
    await seek(host, 3600);
    await extensionButton(host, 'Wogether');
    const panel = host.locator('[data-watch-room-panel]');
    await expect(panel).toBeVisible();
    const expanded = (await panel.boundingBox())!;
    for (const layer of ['dwp-player-everywhere', '[data-testid="pbx-harness-theater"]']) {
      expect(await host.locator(layer).boundingBox()).toMatchObject({ x: 0, width: expanded.x });
    }
    const pause = (await host.locator('#controls button').boundingBox())!;
    expect(pause.x + pause.width / 2).toBeCloseTo(expanded.x / 2, 0);
    await extensionButton(host, 'Invite');
    const guest = await context.newPage();
    await guest.goto(await readInvite(host), { waitUntil: 'commit' });
    await expect(guest).toHaveURL(disney);
    await expect(guest.locator('[data-watch-room-panel]')).toBeVisible();
    await expect.poll(() => position(guest)).toBeCloseTo(3600, 0);
    await expect(guest.locator('body')).toHaveAttribute('data-seeked', 'api');
    expect(await position(host)).toBeCloseTo(3600, 0);

    await extensionButton(guest, 'Play room');
    await expect.poll(() => paused(host)).toBe(false);
    await expect.poll(() => paused(guest)).toBe(false);
    await expect(host.locator('body')).toHaveAttribute('data-played', 'api');
    await seek(host, 1800);
    await expect.poll(() => position(guest)).toBeLessThan(1810);
    expect(await position(guest)).toBeGreaterThan(1799);
    await player(guest).evaluate(node => (node as HTMLElement & { mediaPlayer: { pause(): void } }).mediaPlayer.pause());
    await expect.poll(() => paused(host)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('Disney+ title details offer a room button after the native actions', async () => {
  const { context, options, close } = await setup();
  const id = '68c4fbd3-724d-4318-be62-703e8e071507';
  try {
    await context.route('https://www.disneyplus.com/**', route => route.fulfill({
      contentType: 'text/html',
      body: route.request().url().includes('/browse/')
        ? `<!doctype html><div data-testid="explore-details-view"><section role="main">
          <div data-testid="details-featured-actions" style="display:flex;gap:20px;align-items:flex-start">
          <a data-testid="playback-action-button" aria-label="OYNAT" href="/tr-tr/play/${id}"
            style="display:grid;place-items:center;width:135px;height:48px;border-radius:24px;background:#fff">OYNAT</a>
          <div role="none"><a data-testid="trailer-action-button" aria-label="FRAGMAN"
            href="/tr-tr/play/5674f757-d239-490d-bed4-17e5fb1d735f" style="display:block;width:48px;height:48px"></a></div>
          <div role="none"><button data-testid="add-to-watchlist-button" aria-label="Listeye ekle" style="width:48px;height:48px"></button></div>
          <a style="width:203px;height:48px;margin-block:8px">Start a Teleparty</a></div></section></div>`
        : '<div><dwp-player-everywhere></dwp-player-everywhere></div>',
    }));
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto('https://www.disneyplus.com/tr-tr/browse/entity-0bd1bec3-214c-4ef4-b189-c63b3426e2eb');
    const control = host.locator('[data-testid="details-featured-actions"] > div:has([data-testid="add-to-watchlist-button"]) + span.disney');
    await expect(control).toBeVisible();
    const play = (await host.locator('[data-testid="playback-action-button"]').boundingBox())!;
    expect(await control.boundingBox()).toMatchObject({ y: play.y, width: 135, height: 48 });
    await expect(control).toHaveCSS('--watch-control-border-radius', '24px');
    await expect(control.locator('+ a')).toHaveText('Start a Teleparty');
    await extensionButton(host, 'Wogether');
    await expect(host).toHaveURL(`https://www.disneyplus.com/play/${id}`);
    await expect(host.locator('[data-watch-room-panel]')).toBeVisible();
    await extensionButton(host, 'Invite');
  } finally { await close(); }
});

async function diagnose(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    function panel(node: Node, inRoom = false): string[] {
      const room = inRoom || node.attributes?.includes('Wogether room');
      if (room && node.nodeName === '#text' && node.nodeValue && node.nodeValue.trim().length < 90) return [node.nodeValue];
      return [...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap(child => panel(child, room));
    }
    return {
      room: panel(root).filter(line => !line.includes('http')),
      media: await page.locator('#movie_player video').first().evaluate(node => {
        const video = node as HTMLVideoElement;
        return { duration: video.duration, time: video.currentTime, ready: video.readyState,
          paused: video.paused, ended: video.ended, error: video.error?.code,
          playerClasses: document.querySelector('#movie_player')?.className };
      }),
    };
  } finally { await session.detach(); }
}

test('two room clients play and pause native YouTube playback', async () => {
  test.skip(process.env.WATCH_LIVE !== '1', 'Requires direct public YouTube playback access.');
  test.setTimeout(65_000);
  const { context, options, close } = await setup();
  try {
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO, { waitUntil: 'domcontentloaded' });
    await expect(host.locator('#movie_player video')).toBeAttached();
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const guest = await joinGuest(context, await readInvite(host));
    await extensionButton(guest, 'Play room');
    const playing = (page: Page) => page.locator('#movie_player video').first().evaluate(node => {
      const video = node as HTMLVideoElement;
      return !video.paused && video.currentTime > 0.35;
    });
    try {
      await expect.poll(() => playing(host), { timeout: 12_000 }).toBe(true);
      await expect.poll(() => playing(guest), { timeout: 12_000 }).toBe(true);
      const difference = async () => {
        const times = await Promise.all([host, guest].map(page => page.locator('#movie_player video').first()
          .evaluate(node => (node as HTMLVideoElement).currentTime)));
        return Math.round(Math.abs(times[0]! - times[1]!) * 1000);
      };
      const early = await difference();
      await new Promise(resolve => setTimeout(resolve, 4000));
      console.info('YouTube loopback position difference, early and after 4 seconds:', early, await difference(), 'ms');
    } catch (error) {
      console.info('YouTube room and player status', await Promise.all([diagnose(host), diagnose(guest)]));
      throw error;
    }
    await guest.locator('#movie_player video').first().evaluate(node => (node as HTMLVideoElement).pause());
    await expect.poll(() => host.locator('#movie_player video').first().evaluate(node => (node as HTMLVideoElement).paused)).toBe(true);
  } finally { await close(); }
});

test('a protected invite prompts for the room password before opening the video', async () => {
  const { context, options, close } = await setup();
  try {
    await fixture(context);
    await configureHost(context, options);
    const host = await context.newPage();
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Room settings');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'DIALOG'
      && node.attributes?.includes('room-settings-dialog') === true && node.attributes.includes('open'))).toBeTruthy();
    await clickShadowElement(host, node => node.nodeName === 'INPUT' && node.attributes?.includes('password') === true, 'Room password');
    await host.keyboard.type('screening-room');
    await extensionButton(host, 'Save password');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'P' && !!hasText(node, 'Password protected'))).toBeTruthy();
    await host.keyboard.press('Escape');
    await expect.poll(() => shadowNode(host, node => node.nodeName === 'DIALOG')).toBeUndefined();
    await extensionButton(host, 'Invite');

    const guest = await context.newPage();
    await guest.goto(await readInvite(host), { waitUntil: 'commit' });
    await expect(guest).toHaveURL(options);
    const password = guest.getByLabel('Room password');
    await expect(password).toBeVisible();
    await password.fill('wrong-password');
    await guest.getByRole('button', { name: 'Join room' }).click();
    await expect(guest.getByRole('status')).toHaveText('That room password is incorrect.');
    await expect(password).toHaveValue('');

    await password.fill('screening-room');
    await guest.getByRole('button', { name: 'Join room' }).click();
    await expect(guest).toHaveURL(VIDEO);
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && hasLabel(node, 'Play room'))).toBeTruthy();
    await extensionButton(guest, 'Room settings');
    await expect.poll(() => shadowNode(guest, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Leave room'))).toBeTruthy();
    expect(await shadowNode(guest, node => node.nodeName === 'BUTTON' && !!hasText(node, 'Close room'))).toBeUndefined();
  } finally { await close(); }
});

const SCENE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b1640"/><stop offset=".58" stop-color="#7a3d8a"/><stop offset="1" stop-color="#f0a26a"/></linearGradient></defs>
<rect width="1600" height="900" fill="url(#sky)"/><circle cx="1130" cy="540" r="125" fill="#ffd79c" opacity=".92"/>
<g fill="#fff" opacity=".7"><circle cx="210" cy="120" r="2"/><circle cx="480" cy="210" r="1.6"/><circle cx="760" cy="90" r="2.2"/><circle cx="1320" cy="160" r="1.8"/><circle cx="1480" cy="80" r="1.4"/></g>
<path d="M0 640 260 420 460 600 700 380 980 640 1240 470 1600 700V900H0Z" fill="#3b2357"/>
<path d="M0 760 340 560 620 740 900 590 1200 760 1600 630V900H0Z" fill="#22163a"/></svg>`;

const STORE_FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><title>Northern Lights</title><style>
body { margin: 0; background: #0f0e16; color: #f1eff8; font: 15px/1.4 system-ui, sans-serif; }
ytd-app { display: block; box-sizing: border-box; padding: 26px 30px; }
#movie_player { position: relative; aspect-ratio: 16 / 9; border-radius: 14px; overflow: hidden; background: #000; }
#movie_player video { position: absolute; inset: 0; width: 100%; height: 100%; }
/* Chrome pauses invisible muted videos, so the artwork covers the video instead of hiding it. */
.scene { position: absolute; inset: 0; pointer-events: none;
  background: url("data:image/svg+xml,${encodeURIComponent(SCENE)}") center / cover; }
.shade { position: absolute; inset: auto 0 0; height: 70px; background: linear-gradient(transparent, #0009); }
.progress { position: absolute; inset: auto 18px 40px; height: 4px; border-radius: 2px; background: #ffffff45; }
.progress::before { content: ''; position: absolute; inset: 0 58% 0 0; border-radius: 2px; background: #b9a3ff; }
.time { position: absolute; left: 18px; bottom: 12px; font-size: 13px; color: #fffd; }
ytd-watch-metadata { display: block; margin-top: 18px; }
h1 { margin: 0 0 4px; font-size: 21px; letter-spacing: -.02em; }
.meta { margin: 0 0 14px; color: #aaa4bd; font-size: 14px; }
#top-level-buttons-computed { display: flex; gap: 8px; }
#top-level-buttons-computed button { height: 36px; padding: 0 16px; border: 0; border-radius: 18px;
  background: #26232f; color: #f1eff8; font: inherit; font-weight: 600; }
</style></head><body><ytd-app>
<div id="movie_player"><video class="html5-main-video" muted preload="auto" src="${silentMedia()}"></video>
<div class="scene"></div><div class="shade"></div><div class="progress"></div><div class="time">24:18 / 58:02</div></div>
<ytd-watch-metadata><h1>Northern Lights · Episode 3</h1><p class="meta">Season 1 · Nature documentary</p>
<div id="top-level-buttons-computed"><button>Save</button><button>Share</button></div></ytd-watch-metadata>
</ytd-app></body></html>`;

function brandArt(logo: string, content: string) {
  return `<!doctype html><style>
  html { background: #0f0d1a; }
  body { margin: 0; overflow: hidden; font-family: system-ui, sans-serif; color: #f6f2ff; }
  .art { position: fixed; inset: 0; display: grid; place-items: center;
    background: radial-gradient(120% 140% at 15% 10%, #3a2a63, transparent 60%), linear-gradient(135deg, #1a1530, #0f0d1a); }
  .logo { display: block; flex: none; }
  .logo svg { display: block; width: 100%; height: 100%; }
  .row { display: flex; align-items: center; gap: 22px; }
  h1 { margin: 0; letter-spacing: -.05em; line-height: 1; }
  p { margin: 10px 0 0; color: #cbbff0; }
  ul { display: flex; gap: 10px; padding: 0; margin: 26px 0 0; list-style: none; }
  li { padding: 8px 14px; border: 1px solid #5b4b86; border-radius: 999px; background: #241c3d; color: #e6dcff; font-size: 17px; }
  </style><body><div class="art">${content.replaceAll('LOGO', logo)}</div></body>`;
}

test('store listing images', async () => {
  test.skip(!process.env.STORE_ASSETS, 'Run npm run store:assets to refresh the store images');
  test.setTimeout(120_000);
  const output = resolve('store-assets');
  const hosting = await setup();
  const joining = await setup();
  try {
    for (const { context } of [hosting, joining]) {
      await context.route('https://www.youtube.com/**', route => route.fulfill({ contentType: 'text/html', body: STORE_FIXTURE }));
    }
    await configureHost(hosting.context, hosting.options, 'Alex');
    await configureHost(joining.context, joining.options, 'Sam');
    const host = await hosting.context.newPage();
    await host.setViewportSize({ width: 1280, height: 800 });
    await host.goto(VIDEO);
    await extensionButton(host, 'Wogether');
    await extensionButton(host, 'Invite');
    const invite = await readInvite(host);
    await host.keyboard.press('Escape');
    const guest = await joinGuest(joining.context, invite);
    const say = async (page: Page, text: string) => {
      await clickShadowElement(page, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await expect.poll(() => shadowNode(host, node => node.nodeName === 'SPAN' && !!hasText(node, text))).toBeTruthy();
      // The server rejects a second message from the same person within 650 ms.
      await page.waitForTimeout(700);
    };
    await say(guest, 'Popcorn is ready 🍿');
    await say(host, 'Starting from the aurora scene');
    await extensionButton(host, 'Play room');
    await expect.poll(() => host.locator('video').evaluate(video => (video as HTMLVideoElement).paused)).toBe(false);
    await say(guest, 'Those colors are unreal');
    await say(host, 'Wait for the next part!');
    await clickShadowElement(guest, node => node.nodeName === 'INPUT' && hasLabel(node, 'Message'), 'Message');
    await guest.keyboard.type('No spoil');
    await expect.poll(() => shadowNode(host, node => !!hasText(node, 'Sam is typing…'))).toBeTruthy();
    await host.bringToFront();
    await host.screenshot({ path: join(output, 'screenshot-1-chat.png') });

    await extensionButton(host, 'More emojis');
    await extensionButton(guest, 'Confetti', 3);
    await extensionButton(guest, 'Heart', 3);
    await expect.poll(() => shadowNode(host, node => node.attributes?.includes('floating-emoji') === true && !!hasText(node, '❤️')))
      .toBeTruthy();
    await host.bringToFront();
    await host.screenshot({ path: join(output, 'screenshot-2-reactions.png') });
    await extensionButton(host, 'More emojis');

    await extensionButton(host, 'Take a break');
    await host.waitForTimeout(1800);
    await host.screenshot({ path: join(output, 'screenshot-3-break.png') });

    const logo = await readFile(join(output, 'icon.svg'), 'utf8');
    const art = await hosting.context.newPage();
    const render = async (name: string, width: number, height: number, content: string) => {
      await art.setViewportSize({ width, height });
      await art.setContent(brandArt(logo, content));
      await art.screenshot({ path: join(output, name) });
    };
    await art.setViewportSize({ width: 300, height: 300 });
    await art.setContent(`<!doctype html><style>body { margin: 0 } div { position: fixed; inset: 0 }
      svg { display: block; width: 100%; height: 100% }</style><div>${logo}</div>`);
    await art.screenshot({ path: join(output, 'store-logo-300x300.png'), omitBackground: true });
    await render('promo-small-440x280.png', 440, 280, `<div class="row">
      <div class="logo" style="width:88px;height:88px">LOGO</div>
      <div><h1 style="font-size:46px">Wogether</h1><p style="font-size:19px">Watch together, in sync.</p></div></div>`);
    await render('promo-marquee-1400x560.png', 1400, 560, `<div><div class="row">
      <div class="logo" style="width:140px;height:140px">LOGO</div>
      <div><h1 style="font-size:92px">Wogether</h1><p style="font-size:32px">Watch together in private, synchronized rooms.</p></div></div>
      <ul style="margin-left:172px"><li>Synced playback</li><li>Chat and emoji reactions</li><li>Breaks</li><li>Voice and video</li></ul></div>`);
  } finally {
    await hosting.close();
    await joining.close();
  }
});
