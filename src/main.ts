/**
 * Entry point. First paint does not wait for the platform: the home screen comes up on the local
 * record at once, the SDK is pulled in only where it belongs, and the cloud copy is read once it
 * is there.
 */

import './ui/styles.css';
import { keyOfDate } from './core/time';
import { decodeToken, dealOfRef, readFortune, type Reading } from './core';
import { Progress, type LocalKv } from './core/progress';
import { loadSdk, shouldLoadSdk, ToyPlatform } from './platform/toy';
import type { ToySdk } from './platform/types';
import { App } from './ui/app';
import { Chimes } from './ui/audio';

/** The save key, kept in the browser's own storage when the page is allowed to use it. */
function localStore(): LocalKv | null {
  try {
    const storage = window.localStorage;
    const probe = '__pf_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return {
      get: (key) => storage.getItem(key),
      set: (key, value) => storage.setItem(key, value),
    };
  } catch {
    return null;
  }
}

/** The reading carried by a shared link, re-derived exactly as it was first drawn. */
function sharedReading(today: string): Reading | null {
  let token: string | null;
  try {
    token = new URLSearchParams(window.location.search).get('r');
  } catch {
    return null;
  }
  if (!token) return null;
  const ref = decodeToken(token, today);
  if (ref === null) return null;
  try {
    return readFortune(dealOfRef(ref), ref.wish, ref.picks);
  } catch {
    return null;
  }
}

/** Applies the container's insets as CSS variables, on top of the browser's safe-area fallbacks. */
function applyInsets(inset: { top: number; right: number; bottom: number; left: number }): void {
  const style = document.documentElement.style;
  for (const [name, key] of [
    ['--sat', 'top'],
    ['--sar', 'right'],
    ['--sab', 'bottom'],
    ['--sal', 'left'],
  ] as const) {
    const value = inset[key];
    if (Number.isFinite(value) && value >= 0) style.setProperty(name, `${value}px`);
  }
}

async function boot(): Promise<void> {
  const root = document.getElementById('app');
  if (root === null) return;
  const today = keyOfDate(new Date());
  const platform = new ToyPlatform(null);
  const progress = new Progress({ local: localStore(), remote: null, now: () => keyOfDate(new Date()) });
  const chimes = new Chimes();
  chimes.muted = progress.current.muted;
  const app = new App({
    root,
    doc: document,
    win: window,
    platform,
    progress,
    chimes,
    shared: sharedReading(today),
    now: () => Date.now(),
  });
  app.show('home');

  // The page is hidden (or closed) at the end of a session: let the cloud copy catch up.
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') void progress.flushRemote();
  };
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', () => void progress.flushRemote());

  if (shouldLoadSdk({ pathname: window.location.pathname, framed: window.parent !== window })) {
    const sdk = await loadSdk(document, window as unknown as { toy?: ToySdk });
    platform.attach(sdk);
    if (sdk !== null) {
      // Safe-area reports come from the SDK, so listening starts only once it is here.
      platform.watchSafeArea(applyInsets);
      progress.attachRemote(platform.storage());
      void platform.canShare().then((canShare) => app.setLinkShare(canShare));
    }
  }
  void app.hydrate();

  // Coming back to the page: a cloud write that was waiting goes out, and a startup read
  // that failed gets one more chance.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void app.resume();
  });
}

void boot();
