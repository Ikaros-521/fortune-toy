#!/usr/bin/env node
/**
 * End-to-end test of the built package in a real headless Chrome.
 *
 * Nothing in here talks to the game's own code: the page is driven by real mouse events from the
 * browser's input pipeline, read back through the DOM and the save in `localStorage`, and compared
 * with the pure core bundled separately as an oracle. The platform comes in two pieces — a fake
 * host page that speaks the SDK's postMessage protocol and logs every request, and the real SDK
 * script (fetched once, then served from disk) — so the wire format is checked against the vendor
 * code rather than against our own reading of the documentation.
 *
 * Usage: node tools/e2e/run-e2e.mjs [--only=web-desktop,toy-restore]
 * Needs Chrome; set CHROME_PATH if it is not in a usual place.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { connect, launchChrome, sleep } from './cdp.mjs';
import { PLAIN_PATH, TOY_PATH, startServer } from './harness.mjs';
import { FRAME, PageSession } from './page.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'tools', 'e2e', 'out');
const SDK_URL = 'https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js';
const SDK_ORIGIN = 'https://s1.hdslb.com';
const SAVE_KEY = 'pf_save_v1';
/** Which line of a card each reading position quotes: 现状, 转机, 提醒. */
const LINE_KEYS = ['now', 'turn', 'remind'];
const PICKS = [2, 7, 11];
/**
 * The platform's limiter is said to catch "a batch sent as the page opens". The game spaces
 * metered requests by 300 ms or more; anything closer together than this fails the run.
 */
const MIN_GAP_MS = 250;
const APP_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.240205.004) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 BiliApp/7830300 os/android mobi_app/android channel/master';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const only = (process.argv.find((arg) => arg.startsWith('--only=')) ?? '').slice(7);
const wanted = (name) => only === '' || only.split(',').includes(name);

// ---------- reporting ----------

const makeScenario = (name, title) => ({
  name,
  title,
  checks: [],
  metrics: {},
  problems: [],
  intercepted: [],
  screenshots: [],
});

function check(s, name, ok, detail = '') {
  s.checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) });
  return Boolean(ok);
}

/** `JSON.stringify` with object keys sorted, so key order never counts as a difference. */
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );

function equal(s, name, actual, expected) {
  const a = canonical(actual);
  const e = canonical(expected);
  return check(s, name, a === e, a === e ? '' : `expected ${e}, got ${a}`);
}

/** Key-by-key comparison, so one failing report line names the field that differs. */
function matchFields(s, label, actual, expected) {
  let all = true;
  for (const key of Object.keys(expected)) {
    const a = canonical(actual?.[key]);
    const e = canonical(expected[key]);
    if (a !== e) {
      check(s, `${label}: ${key}`, false, `expected ${e}, got ${a}`);
      all = false;
    }
  }
  if (all) check(s, `${label} (${Object.keys(expected).length} fields)`, true);
  return all;
}

// ---------- build and oracles ----------

async function buildAll() {
  await build({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'warn' });
  await build({ root: ROOT, configFile: join(ROOT, 'vite.lib.config.ts'), logLevel: 'warn' });
}

function measureDist() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(join(ROOT, 'dist'));
  return files
    .map((file) => {
      const buf = readFileSync(file);
      return {
        path: relative(ROOT, file).replaceAll('\\', '/'),
        bytes: buf.length,
        gzip: gzipSync(buf, { level: 9 }).length,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** The vendor SDK, fetched once into an untracked folder and served to the page from disk. */
async function loadSdk() {
  const file = join(ROOT, '.tmp', 'toy-sdk', 'toy-sdk.js');
  if (!existsSync(file)) {
    const res = await fetch(SDK_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = readFileSync(file);
  return {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    served: {
      origin: SDK_ORIGIN,
      url: SDK_URL,
      body: bytes.toString('base64'),
      contentType: 'application/javascript; charset=utf-8',
    },
  };
}

// ---------- reading the page ----------

const screen = (page, name, frame = false) =>
  page.waitFor(`D.querySelector('[data-testid="screen-${name}"]')`, { frame, label: `screen ${name}` });

const homeState = (page, frame = false) =>
  page.probe(
    `var t = function (id) { var el = D.querySelector('[data-testid="' + id + '"]'); return el ? el.textContent.trim() : null; };
     return {
       daily: !!D.querySelector('[data-testid="start-daily"]'),
       viewed: !!D.querySelector('[data-testid="view-daily"]'),
       sky: t('sky'), streak: t('streak'), points: t('points'),
       offline: D.body.textContent.indexOf('进度保存在本机') !== -1,
     };`,
    frame,
  );

const collectionState = (page, frame = false) =>
  page.probe(
    `var stats = {};
     Array.prototype.forEach.call(D.querySelectorAll('.stats .stat'), function (el) {
       stats[el.querySelector('.k').textContent.trim()] = el.querySelector('.v').textContent.trim();
     });
     return {
       stats: stats,
       unlocked: Array.prototype.map.call(D.querySelectorAll('.ctile:not(.locked)'), function (el) { return el.dataset.card; }),
       locked: D.querySelectorAll('.ctile.locked').length,
       tiers: Array.prototype.map.call(D.querySelectorAll('[data-testid="tiers"] > span'), function (el) { return el.textContent.trim(); }),
     };`,
    frame,
  );

const boardState = (page) =>
  page.probe(
    `var t = function (id) { var el = D.querySelector('[data-testid="' + id + '"]'); return el ? el.textContent.trim() : null; };
     var tab = D.querySelector('.tab[aria-selected="true"]');
     return {
       participants: t('participants'), me: t('me'),
       rows: Array.prototype.map.call(D.querySelectorAll('[data-testid="ranks"] > .rank'), function (el) { return el.textContent.replace(/\\s+/g, ' ').trim(); }),
       selected: tab ? tab.dataset.testid : null,
       note: (D.querySelector('.state') || {}).textContent || null,
     };`,
    true,
  );

/** Everything the result screen shows, as text and numbers. */
const resultState = (page, frame = false) =>
  page.probe(
    `return (function () {
      var q = function (s) { return D.querySelector(s); };
      var text = function (el) { return el ? el.textContent.replace(/\\s+/g, ' ').trim() : null; };
      var list = function (s) { return Array.prototype.map.call(D.querySelectorAll(s), text); };
      var aspects = {};
      Array.prototype.forEach.call(D.querySelectorAll('[data-aspect]'), function (el) {
        aspects[el.dataset.aspect] = Number(el.querySelector('.val').textContent);
      });
      var items = D.querySelectorAll('.items .item');
      var watch = items[2].querySelector('.v');
      var ring = q('[data-score]');
      var qr = q('[data-testid="qr"]');
      var qrImg = qr ? qr.querySelector('img') : null;
      return {
        tier: text(q('[data-testid="tier"]')),
        score: ring ? Number(ring.dataset.score) : NaN,
        scoreText: text(q('[data-testid="score"]')),
        hits: Number((String(text(q('[data-testid="hits"]'))).match(/命中\\s*(\\d+)/) || [])[1]),
        aspects: aspects,
        chosen: (q('.aspect.chosen') || {}).dataset ? q('.aspect.chosen').dataset.aspect : null,
        color: text(items[0].querySelector('.v')),
        number: text(items[1].querySelector('.v')),
        watch: watch && watch.firstChild ? watch.firstChild.nodeValue.trim() : null,
        direction: text(items[3].querySelector('.v')),
        do: list('.dd.do .words > span'),
        dont: list('.dd.dont .words > span'),
        bareWords: Array.prototype.reduce.call(D.querySelectorAll('.dd .words'), function (n, el) {
          return n + Array.prototype.filter.call(el.childNodes, function (node) {
            return node.nodeType === 3 && node.nodeValue.trim() !== '';
          }).length;
        }, 0),
        advice: text(q('.advice')),
        cards: Array.prototype.map.call(D.querySelectorAll('.rcard'), function (el) {
          return { id: el.dataset.card, name: text(el.querySelector('.cname')), pos: text(el.querySelector('.pos')), line: text(el.querySelector('.line')), lucky: el.classList.contains('lucky') };
        }),
        lucky: Array.prototype.map.call(D.querySelectorAll('.mini-card'), function (el) { return el.dataset.lucky; }),
        buttons: Array.prototype.map.call(D.querySelectorAll('[data-testid="actions"] button'), function (b) { return b.dataset.testid; }),
        notice: text(q('.notice')),
        qr: qr ? { img: !!qrImg, prefix: qrImg ? qrImg.src.slice(0, 22) : null } : null,
      };
    })()`,
    frame,
  );

/** What the model says the result screen should show for `reading`. */
function expected(reading) {
  const flat = {};
  for (const id of Object.keys(reading.aspects)) flat[`aspects.${id}`] = reading.aspects[id];
  return {
    tier: oracle.tierName(reading.tier),
    score: reading.score,
    hits: reading.hits,
    chosen: reading.wish,
    color: reading.color.name,
    number: String(reading.number),
    watch: reading.watch.name,
    direction: reading.direction,
    do: reading.do,
    dont: reading.dont,
    advice: reading.advice,
    cards: reading.cards.map((card, i) => ({
      id: card.id,
      name: card.name,
      pos: oracle.POSITION_LABELS[i],
      line: card.lines[LINE_KEYS[i]],
      lucky: reading.lucky.includes(card.id),
    })),
    lucky: [...reading.lucky],
    ...flat,
  };
}

const flatten = (shown) => {
  const out = { ...shown };
  delete out.aspects;
  for (const [id, value] of Object.entries(shown.aspects ?? {})) out[`aspects.${id}`] = value;
  return out;
};

/** Paint and navigation timing of the document under test. */
const timing = (page, frame) =>
  page.probe(
    `var paint = {};
     Array.prototype.forEach.call(W.performance.getEntriesByType('paint'), function (e) { paint[e.name] = Math.round(e.startTime); });
     var nav = W.performance.getEntriesByType('navigation')[0];
     return {
       paint: paint,
       domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
       load: nav ? Math.round(nav.loadEventEnd) : null,
       resources: W.performance.getEntriesByType('resource').map(function (r) {
         return { name: r.name.split('/').pop().split('?')[0], ms: Math.round(r.duration), bytes: r.encodedBodySize };
       }),
     };`,
    frame,
  );

async function layoutCheck(s, page, label, frame = false, grid = null) {
  const l = await page.layout(frame, grid);
  // Guards the rig itself: under mobile emulation a host page without a viewport declaration lays
  // out at 980 px, and the Toy inside it would be tested as a desktop page without anyone noticing.
  equal(s, `${label}: laid out at the width of the device under test`, l.viewportWidth, page.viewport.width);
  check(
    s,
    `${label}: the page is exactly as wide as the viewport`,
    l.scrollWidth <= l.viewportWidth,
    `scrollWidth ${l.scrollWidth}, viewport ${l.viewportWidth}`,
  );
  check(
    s,
    `${label}: no control sticks out of the viewport`,
    l.overflowing.length === 0,
    l.overflowing.join(', '),
  );
  check(
    s,
    `${label}: every control is at least 40 px on its short side`,
    l.smallestControl === null || l.smallestControl >= 40,
    `smallest ${l.smallestControl}px`,
  );
  s.metrics.layout ??= {};
  s.metrics.layout[label] = {
    viewportWidth: l.viewportWidth,
    scrollWidth: l.scrollWidth,
    smallestControl: l.smallestControl,
    tallestControl: l.tallestControl,
    gridColumns: l.gridColumns || null,
    cell: l.cell,
  };
  return l;
}

async function shot(s, page, name, { frame = false, fullPage = true } = {}) {
  const file = join(OUT, 'shots', `${s.name}-${name}.png`);
  await page.screenshot(file, { frame, fullPage });
  s.screenshots.push(relative(ROOT, file).replaceAll('\\', '/'));
}

/** The spread is seeded from the wall-clock second the first card was turned. */
function nonceCandidates(pressedAt) {
  const out = new Set();
  // The press is timestamped just before the event is dispatched; allow for its delivery.
  for (let second = Math.floor(pressedAt / 1000); second <= Math.floor((pressedAt + 200) / 1000); second++)
    out.add(second % oracle.MAX_NONCE);
  return [...out];
}

/** From the wish screen to the result screen, through real clicks. Returns press times. */
async function pickCards(page, s, { frame, wish, label }) {
  await page.click(`wish-${wish}`, frame);
  await screen(page, 'pick', frame);
  const grid = await layoutCheck(s, page, `${label}: pick`, frame, 'grid');
  equal(
    s,
    `${label}: pick: twelve cards`,
    await page.probe(`return D.querySelectorAll('[data-testid^="card-"]').length;`, frame),
    12,
  );
  equal(
    s,
    `${label}: pick: grid columns follow the stylesheet breakpoint`,
    grid.gridColumns,
    grid.viewportWidth >= 440 ? 4 : 3,
  );
  check(
    s,
    `${label}: pick: every card is at least 44 × 44 px`,
    grid.cell !== null && grid.cell.w >= 44 && grid.cell.h >= 44,
    JSON.stringify(grid.cell),
  );
  await shot(s, page, `${label}-pick`, { frame });
  const first = await page.click('card-2', frame);
  equal(
    s,
    `${label}: pick: the counter after the first card`,
    await page.text('picked', frame),
    '已选 1 / 3',
  );
  await page.click('card-2', frame);
  equal(
    s,
    `${label}: pick: tapping the same card twice counts it once`,
    await page.text('picked', frame),
    '已选 1 / 3',
  );
  await page.click('card-7', frame);
  await page.click('card-11', frame);
  equal(s, `${label}: pick: the counter reaches three`, await page.text('picked', frame), '已选 3 / 3');
  await screen(page, 'result', frame);
  return first.pressedAt;
}

/** The reading the page shows against the reading the model derives from the stored record. */
async function checkDailyResult(page, s, label, { frame = false, pressedAt = null } = {}) {
  const save = await page.save();
  const record = save?.daily;
  if (!check(s, `${label}: the daily record is on disk`, record !== null && record !== undefined))
    return null;
  equal(
    s,
    `${label}: the record keeps the wish and the three positions`,
    [record.wish, record.picks],
    ['travel', PICKS],
  );
  if (pressedAt !== null) {
    const allowed = nonceCandidates(pressedAt);
    check(
      s,
      `${label}: the spread is seeded from the second the first card was turned`,
      allowed.includes(record.nonce),
      `nonce ${record.nonce}, candidates ${allowed.join('/')}`,
    );
  }
  const reading = oracle.readFortune(
    oracle.makeDeal(record.date, save.seed, 'daily', record.nonce),
    record.wish,
    record.picks,
  );
  await sleep(1250); // the ring counts up over 1.1 s
  const shown = await resultState(page, frame);
  matchFields(s, label, flatten(shown), expected(reading));
  equal(s, `${label}: the ring counts up to the score`, shown.scoreText, String(reading.score));
  equal(s, `${label}: 宜 and 忌 are laid out as separate words`, shown.bareWords, 0);
  return { save, record, reading, shown };
}

// ---------- the fake host ----------

const hostLog = (page) => page.eval('JSON.parse(JSON.stringify(window.__host.log))');
const hostStore = (page) => page.eval('JSON.parse(JSON.stringify(window.__host.store))');
const rpc = (log, kind, op) =>
  log.filter((entry) => entry.kind === kind && (op === undefined || entry.op === op));
/** Requests the platform's limiter counts: cloud storage and boards. */
const metered = (log) => log.filter((entry) => entry.kind === 'storage' || entry.kind === 'rank');
const gaps = (entries) => entries.slice(1).map((entry, i) => entry.t - entries[i].t);
/** The stored text as an object, or `null` when it is not JSON. */
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const counts = (log) => {
  const out = {};
  for (const entry of log) {
    const key = [entry.kind, entry.op].filter(Boolean).join(':');
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
};
const spaced = (s, label, entries) => {
  const g = gaps(entries);
  return check(
    s,
    `${label}: at least ${MIN_GAP_MS} ms apart`,
    g.every((gap) => gap >= MIN_GAP_MS),
    `gaps ${g.join(', ')} ms`,
  );
};

/** Reloads only the Toy iframe; the host page, and so its log and store, stay. */
async function reloadToy(page) {
  await page.probe('W.__beforeReload = true; return true;', true);
  await page.eval(`setTimeout(function () { ${FRAME}.contentWindow.location.reload(); }, 0); true;`);
  await page.waitFor('!W.__beforeReload && D.querySelector(\'[data-testid="screen-home"]\')', {
    frame: true,
    label: 'home after the iframe reload',
  });
}

// ---------- scenarios ----------

let server;
let oracle;
let sdk;

async function withPage(raw, name, title, options, run) {
  const session = await raw.newPage();
  const page = new PageSession(session, server.origin, name);
  const s = makeScenario(name, title);
  try {
    await page.open({
      ...options.viewport,
      userAgent: options.userAgent ?? null,
      served: sdk ?? null,
    });
    await page.clearStorage();
    await run(page, s);
    check(
      s,
      'no page errors, failed requests or error responses',
      page.problems.length === 0,
      page.problems.join(' | '),
    );
  } catch (error) {
    check(
      s,
      'scenario ran to the end',
      false,
      String(error?.stack ?? error)
        .split('\n')
        .slice(0, 4)
        .join(' / '),
    );
  }
  s.problems = page.problems;
  s.intercepted = page.intercepted;
  await session.close();
  return s;
}

/** The open web, framed by nothing: the daily reading, the share link, the collection, the record. */
async function webFlow(page, s) {
  const url = `${server.origin}${PLAIN_PATH}/index.html`;
  await page.goto(url);
  await screen(page, 'home');
  s.metrics.timing = await timing(page);
  const today = oracle.keyOfDate(new Date());
  const sky = oracle.skyOf(today, 480);

  const home = await homeState(page);
  equal(
    s,
    'home: the sky line matches the model',
    home.sky,
    `${oracle.moonPhaseName(sky.moonPhase)} · ${oracle.WEEKDAY_NAMES[sky.weekday]} · ${sky.solarTerm}`,
  );
  check(s, 'home: a new player is offered the daily reading', home.daily && !home.viewed);
  equal(s, 'home: streak copy for a new player', home.streak, '今天来测，开始你的连续记录');
  equal(s, 'home: month points start at zero', home.points, '本月已累计 0 分');
  check(s, 'home: says the record is kept on this device', home.offline);
  await layoutCheck(s, page, 'home');
  await shot(s, page, 'home', { fullPage: false });
  let save = await page.save();
  if (save === null) {
    // Nothing has changed yet, so nothing needed saving; one change must create the record.
    await page.click('sound');
    await page.click('sound');
    save = await page.save();
  }
  check(
    s,
    'the local record exists and carries an 8-hex seed',
    /^[0-9a-f]{8}$/.test(save?.seed ?? ''),
    String(save?.seed),
  );
  s.metrics.saveBytesOnDisk = Buffer.byteLength(
    await page.eval(`localStorage.getItem('${SAVE_KEY}') || ''`),
    'utf8',
  );

  // --- the daily reading ---
  await page.click('start-daily');
  await screen(page, 'wish');
  await layoutCheck(s, page, 'wish');
  await shot(s, page, 'wish');
  const pressedAt = await pickCards(page, s, { frame: false, wish: 'travel', label: 'daily' });
  const first = await checkDailyResult(page, s, 'daily result', { pressedAt });
  if (first === null) return;
  const { reading } = first;
  equal(s, 'daily result: buttons are download, copy link and home', first.shown.buttons, [
    'save-image',
    'copy-link',
    'home',
  ]);
  equal(s, 'daily result: no "already revealed" notice on a fresh reveal', first.shown.notice, null);
  equal(s, 'daily result: no QR code outside the platform', first.shown.qr, null);
  await layoutCheck(s, page, 'result');
  await shot(s, page, 'result');

  // --- poster and link ---
  await page.probe(
    `W.__posters = []; var create = W.URL.createObjectURL.bind(W.URL);
     W.URL.createObjectURL = function (blob) { W.__posters.push(blob); return create(blob); }; return true;`,
  );
  await page.click('save-image');
  // The poster is encoded asynchronously before it is offered as a download.
  await page.waitFor('W.__posters.length > 0 || !!D.querySelector(".overlay")', {
    timeout: 5000,
    label: 'the poster being offered',
  });
  const poster = await page.probe(
    `return W.__posters.length ? W.createImageBitmap(W.__posters[0]).then(function (bitmap) {
       return { type: W.__posters[0].type, bytes: W.__posters[0].size, width: bitmap.width, height: bitmap.height };
     }) : null;`,
  );
  s.metrics.poster = poster;
  check(
    s,
    'save: the poster is a 750 × 1334 JPEG',
    poster !== null && poster.width === 750 && poster.height === 1334 && /jpe?g/.test(poster.type),
    JSON.stringify(poster),
  );
  check(
    s,
    'save: a dispatched download needs no fallback overlay',
    !(await page.probe(`return !!D.querySelector('.overlay');`)),
  );

  await page.probe(
    `W.__copied = null; return !!(navigator.clipboard && Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true, value: function (text) { W.__copied = text; return Promise.resolve(); },
    }));`,
  );
  await page.click('copy-link');
  const copied = new URL(await page.probe('return W.__copied;'));
  const token = oracle.encodeToken({
    dateKey: reading.dateKey,
    userSeed: reading.userSeed,
    mode: reading.mode,
    nonce: reading.nonce,
    wish: reading.wish,
    picks: [...reading.picks],
  });
  equal(s, 'share link: points back at this page', `${copied.origin}${copied.pathname}`, url);
  equal(s, 'share link: carries the reading as a token', copied.searchParams.get('r'), token);
  const ref = oracle.decodeToken(token, today);
  check(
    s,
    'share link: the token decodes to the same reading',
    ref !== null && oracle.readFortune(oracle.dealOfRef(ref), ref.wish, ref.picks).score === reading.score,
  );
  equal(
    s,
    'share link: confirms the copy',
    await page.probe(`return (D.querySelector('.toast') || {}).textContent || null;`),
    '已复制',
  );

  // --- locked for the day ---
  await page.click('home');
  await screen(page, 'home');
  const locked = await homeState(page);
  check(s, 'home after the reading: it can be viewed but not replayed', locked.viewed && !locked.daily);
  equal(s, 'home after the reading: streak copy', locked.streak, '今天已测，明天接着来');
  equal(
    s,
    'home after the reading: month points equal the score',
    locked.points,
    `本月已累计 ${reading.score} 分`,
  );
  await page.click('view-daily');
  await screen(page, 'result');
  await sleep(1250); // every visit to the result screen plays the count-up
  const again = await resultState(page);
  matchFields(s, 'reopened result', flatten(again), expected(reading));
  equal(s, 'reopened result: says today is locked', again.notice, '今天的运势已经揭晓，明天再来');
  equal(s, 'reopened result: the ring settles on the same score', again.scoreText, String(reading.score));

  await page.goto(url);
  await screen(page, 'home');
  const reloaded = await homeState(page);
  check(s, 'after a reload the daily reading is still locked', reloaded.viewed && !reloaded.daily);
  equal(s, 'after a reload the month points survive', reloaded.points, `本月已累计 ${reading.score} 分`);
  equal(s, 'after a reload the seed is the same', (await page.save()).seed, save.seed);

  // --- collection ---
  await page.click('open-collection');
  await screen(page, 'collection');
  const collection = await collectionState(page);
  equal(s, 'collection: counts one reading and one day', collection.stats, {
    测过的局数: '1',
    直觉命中率: `${Math.round((reading.hits / 3) * 100)}%`,
    最长连续天数: '1',
    累计测过的天数: '1',
  });
  equal(
    s,
    'collection: the three drawn cards are met, the other nine are not',
    [collection.unlocked.length, collection.locked],
    [3, 9],
  );
  equal(
    s,
    'collection: one reading in its tier, none elsewhere',
    collection.tiers,
    ['大吉', '吉', '中吉', '小吉', '平'].map(
      (name) => `${name} ${name === oracle.tierName(reading.tier) ? 1 : 0} 次`,
    ),
  );
  await layoutCheck(s, page, 'collection');
  await shot(s, page, 'collection');

  // --- the board is a platform feature ---
  await page.click('back');
  await screen(page, 'home');
  await page.click('open-board');
  await screen(page, 'board');
  equal(
    s,
    'board: outside the platform it says so and nothing is fetched',
    await page.probe(`return D.querySelector('.state').textContent.trim();`),
    '在平台内打开可查看榜单',
  );

  // --- a free reading ---
  await page.click('back');
  await screen(page, 'home');
  const before = await page.save();
  await page.click('start-free');
  await screen(page, 'wish');
  const freePressedAt = await pickCards(page, s, { frame: false, wish: 'mood', label: 'free' });
  // A free reading keeps no record, so the spread is found again from the candidates around the tap.
  const freeShown = flatten(await resultState(page));
  const found = nonceCandidates(freePressedAt)
    .map((nonce) => oracle.readFortune(oracle.makeDeal(today, before.seed, 'free', nonce), 'mood', PICKS))
    .filter(
      (candidate) =>
        freeShown.tier === oracle.tierName(candidate.tier) && freeShown.score === candidate.score,
    );
  check(
    s,
    'free result: matches the model for exactly one candidate seed',
    found.length === 1,
    `${found.length} candidates matched (tier ${freeShown.tier}, score ${freeShown.score})`,
  );
  if (found.length === 1) matchFields(s, 'free result', freeShown, expected(found[0]));
  const freeButtons = await page.probe(
    `return Array.prototype.map.call(D.querySelectorAll('[data-testid="actions"] button'), function (b) { return b.dataset.testid; });`,
  );
  check(s, 'free result: offers another go', freeButtons.includes('again'), freeButtons.join(','));
  await shot(s, page, 'free-result');
  await page.click('again');
  await screen(page, 'wish');
  const after = await page.save();
  equal(
    s,
    'a free reading adds to the count but not to the streak or the points',
    [after.readings, after.streak, after.month.points, after.days],
    [2, 1, reading.score, 1],
  );

  // --- sound toggle persists ---
  await page.click('back');
  await screen(page, 'home');
  const wasMuted = after.muted === true;
  await page.click('sound');
  equal(
    s,
    'sound: the button flips',
    await page.probe(`return D.querySelector('[data-testid="sound"]').title;`),
    wasMuted ? '关音效' : '开音效',
  );
  equal(s, 'sound: the choice is saved', (await page.save()).muted, !wasMuted);
  await page.goto(url);
  await screen(page, 'home');
  equal(
    s,
    'sound: the choice survives a reload',
    await page.probe(`return D.querySelector('[data-testid="sound"]').title;`),
    wasMuted ? '关音效' : '开音效',
  );

  equal(s, 'the page loads nothing from outside', page.intercepted, []);
}

/** Inside the fake Toy host: the SDK handshake, the request budget, boards, QR, saving. */
async function toyFlow(page, s, { app }) {
  const query = new URLSearchParams({ src: `${TOY_PATH}/index.html` });
  await page.goto(`${server.origin}/host.html?${query}`);
  await screen(page, 'home', true);
  await page.waitFor(
    `window.__host.log.some(function (e) { return e.kind === 'storage' && e.op === 'get'; })`,
    {
      label: 'startup cloud read',
    },
  );
  await sleep(600);
  let log = await hostLog(page);
  const startLog = log;
  const home = await homeState(page, true);
  equal(
    s,
    'startup: one cloud read, for the one save key',
    rpc(startLog, 'storage', 'get').map((e) => e.keys),
    [[SAVE_KEY]],
  );
  equal(
    s,
    'startup: no cloud write and no rank request',
    [rpc(startLog, 'storage', 'set').length, rpc(startLog, 'rank').length],
    [0, 0],
  );
  equal(
    s,
    'startup: the SDK was greeted once for a clean handshake',
    startLog.filter((e) => e.kind === 'ready').length,
    1,
  );
  check(s, 'home in the platform: no "kept on this device" line', !home.offline);
  equal(
    s,
    app
      ? 'startup (app): subscribes to container changes'
      : 'startup (web): no container subscription on a host without it',
    rpc(startLog, 'containerSubscribe', 'add').length,
    app ? 1 : 0,
  );
  s.metrics.startup = {
    requests: counts(startLog),
    readyAtMs: startLog.find((e) => e.kind === 'ready')?.t ?? null,
    firstReadAtMs: rpc(startLog, 'storage', 'get')[0]?.t ?? null,
    timing: await timing(page, true),
  };
  if (app) {
    // The host pushed an inset on subscribing; the page must have applied it as CSS variables.
    const insets = await page.probe(
      `var st = D.documentElement.style; return [st.getPropertyValue('--sat'), st.getPropertyValue('--sar'), st.getPropertyValue('--sab'), st.getPropertyValue('--sal')];`,
      true,
    );
    equal(s, 'app: the pushed safe-area inset becomes CSS variables', insets, ['44px', '0px', '34px', '0px']);
    const padding = await page.probe(
      `return W.getComputedStyle(D.querySelector('.screen')).paddingTop;`,
      true,
    );
    check(s, 'app: the first screen clears the inset', parseFloat(padding) >= 44, `padding-top ${padding}`);
    s.metrics.safeArea = { insets, screenPaddingTop: padding };
  }
  await layoutCheck(s, page, 'home', true);
  await shot(s, page, 'home', { frame: true, fullPage: false });

  // --- the daily reading ---
  let mark = log.length;
  await page.click('start-daily', true);
  await screen(page, 'wish', true);
  const pressedAt = await pickCards(page, s, { frame: true, wish: 'travel', label: 'daily' });
  await screen(page, 'result', true);
  await page.waitFor(
    `window.__host.log.filter(function (e) { return e.kind === 'rank' && e.op === 'submit'; }).length === 2`,
    {
      label: 'both rank submissions',
    },
  );
  await sleep(500);
  log = await hostLog(page);
  const first = await checkDailyResult(page, s, 'daily result', { frame: true, pressedAt });
  if (first === null) return;
  const { reading, save } = first;
  const shown = first.shown;

  const reveal = log.slice(mark);
  const submits = rpc(reveal, 'rank', 'submit');
  equal(
    s,
    'reveal: board 1 gets the month points',
    [submits[0]?.board, submits[0]?.score],
    [1, reading.score],
  );
  equal(
    s,
    'reveal: with the tier mix as the note',
    submits[0]?.scoreNote,
    `${oracle.tierName(reading.tier)} 1 次`,
  );
  equal(s, 'reveal: board 2 gets the longest streak', [submits[1]?.board, submits[1]?.score], [2, 1]);
  const writes = rpc(reveal, 'storage', 'set');
  equal(s, 'reveal: one cloud write', writes.length, 1);
  const written = writes[0]?.items?.find((item) => item.key === SAVE_KEY)?.value ?? '';
  s.metrics.cloudValueBytes = Buffer.byteLength(written, 'utf8');
  check(
    s,
    'reveal: the cloud copy fits the 1024-byte limit',
    written.length > 0 && s.metrics.cloudValueBytes <= 1024,
    `${s.metrics.cloudValueBytes} bytes`,
  );
  equal(s, 'reveal: the cloud copy holds the record', parseJson(written)?.daily, save.daily);
  const revealOrder = metered(reveal);
  equal(
    s,
    'reveal: request order is submit, save, submit',
    revealOrder.map((e) => `${e.kind}:${e.op}:${e.board ?? ''}`),
    ['rank:submit:1', 'storage:set:', 'rank:submit:2'],
  );
  spaced(s, 'reveal: metered requests', revealOrder);
  s.metrics.reveal = { atMs: revealOrder.map((e) => e.t - revealOrder[0].t), gaps: gaps(revealOrder) };

  equal(s, 'daily result: buttons are save and home', shown.buttons, ['save-image', 'home']);
  check(s, 'daily result: a QR code is shown', shown.qr !== null && shown.qr.img, JSON.stringify(shown.qr));
  equal(s, 'daily result: the QR code was requested once', rpc(log, 'qrCode').length, 1);
  await layoutCheck(s, page, 'result', true);
  await shot(s, page, 'result', { frame: true });

  // --- saving: there is no photo album behind a browser host ---
  mark = log.length;
  await page.click('save-image', true);
  await sleep(600);
  log = await hostLog(page);
  const overlay = await page.probe(
    `return new Promise(function (resolve) {
       var img = D.querySelector('.overlay img');
       if (!img) return resolve(null);
       var probe = new W.Image();
       probe.onload = function () { resolve({ width: probe.naturalWidth, height: probe.naturalHeight, bytes: Math.round(img.src.length * 0.75), src: img.src }); };
       probe.onerror = function () { resolve({ error: true }); };
       probe.src = img.src;
     });`,
    true,
  );
  const { src: posterSrc, ...posterFacts } = overlay ?? {};
  s.metrics.save = {
    overlay: overlay === null ? null : posterFacts,
    toast: await page.probe(`return (D.querySelector('.toast') || {}).textContent || null;`, true),
    requests: counts(log.slice(mark)),
  };
  if (overlay !== null && overlay.width === 750) {
    check(s, 'save: with no album, the picture itself is offered at full size', true);
    writeFileSync(join(OUT, 'shots', `${s.name}-poster.jpg`), Buffer.from(posterSrc.split(',')[1], 'base64'));
    await page.click('overlay-close', true);
    check(s, 'save: the overlay closes', !(await page.probe(`return !!D.querySelector('.overlay');`, true)));
  } else {
    check(
      s,
      'save: without an album the player is told what happened',
      overlay !== null || s.metrics.save.toast !== null,
      JSON.stringify(s.metrics.save),
    );
  }

  // --- boards ---
  mark = log.length;
  await page.click('home', true);
  await screen(page, 'home', true);
  await page.click('open-board', true);
  await page.waitFor(`D.querySelector('[data-testid="ranks"]')`, { frame: true, label: 'month board' });
  await sleep(400);
  log = await hostLog(page);
  let batch = metered(log.slice(mark));
  // The SDK encodes the period as a number on the wire: 1 all-time, 2 month, 3 week, 4 day.
  equal(
    s,
    "board: opening it reads the month list and the player's own rank (period 2 = month)",
    batch.map((e) => `${e.op}:${e.board}:${e.period}`),
    ['list:1:2', 'my:1:2'],
  );
  equal(
    s,
    'board: the list is asked for with its participant count',
    rpc(log.slice(mark), 'rank', 'list')[0]?.withTotal,
    true,
  );
  spaced(s, 'board: the two reads', batch);
  const month = await boardState(page);
  equal(s, 'board: participants and own rank', [month.participants, month.me], ['128 人参与', '我是第 7 名']);
  check(
    s,
    'board: five rows, leader first (avatar initial, name, score, unit)',
    month.rows.length === 5 && month.rows[0] === '1AAda2800分',
    month.rows.join(' | '),
  );
  equal(s, 'board: the month tab is selected', month.selected, 'tab-month');
  await layoutCheck(s, page, 'board', true);
  await shot(s, page, 'board-month', { frame: true });

  mark = log.length;
  await page.click('tab-streak', true);
  await sleep(700);
  log = await hostLog(page);
  batch = metered(log.slice(mark));
  equal(
    s,
    'board: the other tab reads the all-time list and rank (period 1 = all)',
    batch.map((e) => `${e.op}:${e.board}:${e.period}`),
    ['list:2:1', 'my:2:1'],
  );
  spaced(s, 'board: the other tab', batch);
  equal(s, 'board: the streak tab is selected', (await boardState(page)).selected, 'tab-streak');
  await shot(s, page, 'board-streak', { frame: true });

  mark = log.length;
  await page.click('tab-month', true);
  await sleep(500);
  equal(
    s,
    'board: a tab already read is not fetched again',
    metered((await hostLog(page)).slice(mark)).length,
    0,
  );
  mark = log.length;
  await page.click('refresh', true);
  await sleep(700);
  log = await hostLog(page);
  batch = metered(log.slice(mark));
  equal(
    s,
    'board: a refresh reads the current tab once more',
    batch.map((e) => `${e.op}:${e.board}:${e.period}`),
    ['list:1:2', 'my:1:2'],
  );
  spaced(s, 'board: the refresh', batch);

  mark = log.length;
  await page.click('back', true);
  await screen(page, 'home', true);
  await page.click('open-collection', true);
  await screen(page, 'collection', true);
  await page.click('back', true);
  await screen(page, 'home', true);
  await page.click('open-board', true);
  await page.waitFor(`D.querySelector('[data-testid="ranks"]')`, { frame: true, label: 'board again' });
  await sleep(300);
  equal(
    s,
    'the collection and a reopened board cost no requests',
    metered((await hostLog(page)).slice(mark)).length,
    0,
  );

  mark = log.length;
  await page.click('back', true);
  await page.click('view-daily', true);
  await screen(page, 'result', true);
  await sleep(400);
  log = await hostLog(page);
  equal(
    s,
    'a reopened result submits nothing and reuses its QR code',
    [metered(log.slice(mark)).length, rpc(log, 'qrCode').length],
    [0, 1],
  );

  // --- the whole session ---
  const all = metered(log);
  spaced(s, 'session: every metered request', all);
  s.metrics.requests = counts(log);
  s.metrics.closestGapMs = all.length > 1 ? Math.min(...gaps(all)) : null;
  // The SDK's own telemetry (`sdk_metric`, `jsb`) is the vendor's business and is only logged.
  const budget = Object.fromEntries(
    Object.entries(s.metrics.requests).filter(([key]) => /^(storage|rank):|^qrCode$|^ready$/.test(key)),
  );
  equal(s, 'session: the whole request budget — the game asked for nothing else', budget, {
    ready: 1,
    'storage:get': 1,
    'storage:set': 1,
    'rank:submit': 2,
    'rank:list': 3,
    'rank:my': 3,
    qrCode: 1,
  });
  equal(s, 'the only external request is the SDK script', page.intercepted, [SDK_URL]);
}

/** Wipe the device, reload inside the same host: the cloud copy must bring the day back. */
async function toyRestore(page, s) {
  const before = await page.save();
  const cloud = (await hostStore(page))[SAVE_KEY];
  check(s, 'restore: the host holds a cloud copy', typeof cloud === 'string', String(cloud).slice(0, 40));
  await page.clearStorage();
  equal(s, 'restore: the device record is gone', await page.save(), null);
  const readsBefore = rpc(await hostLog(page), 'storage', 'get').length;
  const writesBefore = rpc(await hostLog(page), 'storage', 'set').length;

  await reloadToy(page);
  await page.waitFor(
    `window.__host.log.filter(function (e) { return e.kind === 'storage' && e.op === 'get'; }).length > ${readsBefore} && !D.querySelector('[data-testid="start-daily"]')`,
    { frame: true, label: 'the day restored from the cloud' },
  );
  await sleep(500);
  const home = await homeState(page, true);
  check(s, "restore: today's reading is back and still locked", home.viewed && !home.daily);
  equal(s, 'restore: points came back', home.points, `本月已累计 ${before.month.points} 分`);
  const after = await page.save();
  equal(s, 'restore: same seed, same record', [after.seed, after.daily], [before.seed, before.daily]);
  equal(
    s,
    'restore: the reload cost one read and no write',
    [
      rpc(await hostLog(page), 'storage', 'get').length - readsBefore,
      rpc(await hostLog(page), 'storage', 'set').length - writesBefore,
    ],
    [1, 0],
  );
  await shot(s, page, 'restored-home', { frame: true, fullPage: false });
}

/** A refused startup read must not be followed by a blind write that could bury the cloud copy. */
async function toyReadFailure(page, s) {
  const query = new URLSearchParams({ src: `${TOY_PATH}/index.html`, fail: 'storage:get' });
  await page.goto(`${server.origin}/host.html?${query}`);
  await screen(page, 'home', true);
  await page.waitFor(
    `window.__host.log.some(function (e) { return e.kind === 'storage' && e.op === 'get'; })`,
    {
      label: 'the refused startup read',
    },
  );
  await sleep(300);
  await page.click('start-free', true);
  await screen(page, 'wish', true);
  await pickCards(page, s, { frame: true, wish: 'social', label: 'offline' });
  await sleep(1500);
  let log = await hostLog(page);
  check(s, 'refused read: the page still plays to a result', (await page.text('tier', true)) !== null);
  equal(
    s,
    'refused read: nothing was written over the unread copy',
    [rpc(log, 'storage', 'get').length, rpc(log, 'storage', 'set').length],
    [1, 0],
  );
  equal(s, 'refused read: the reading is still kept on the device', (await page.save()).readings, 1);

  // The page reports being visible again (the tab coming back): the read gets another chance.
  await page.probe(`D.dispatchEvent(new W.Event('visibilitychange')); return true;`, true);
  await page.waitFor(
    `window.__host.log.filter(function (e) { return e.kind === 'storage' && e.op === 'set'; }).length === 1`,
    { label: 'the reading made while unsaved, written once the read went through' },
  );
  const firstWrite =
    rpc(await hostLog(page), 'storage', 'set')[0]?.items?.find((item) => item.key === SAVE_KEY)?.value ?? '';
  const caughtUp = JSON.parse(firstWrite);
  equal(
    s,
    'after the retry: the reading made while unsaved goes up without a further tap',
    [caughtUp.readings, caughtUp.daily],
    [1, null],
  );

  await page.click('back', true);
  await screen(page, 'home', true);
  await page.click('start-free', true);
  await screen(page, 'wish', true);
  await pickCards(page, s, { frame: true, wish: 'progress', label: 'reconnected' });
  await page.waitFor(
    `window.__host.log.filter(function (e) { return e.kind === 'storage' && e.op === 'set'; }).length === 2`,
    { label: 'the next write' },
  );
  log = await hostLog(page);
  const own = metered(log);
  equal(
    s,
    'session: read (refused), read, write, write — nothing else',
    own.map((e) => `${e.kind}:${e.op}`),
    ['storage:get', 'storage:get', 'storage:set', 'storage:set'],
  );
  spaced(s, 'the retried read and the writes', own.slice(1));
  const second = rpc(log, 'storage', 'set')[1]?.items?.find((item) => item.key === SAVE_KEY)?.value ?? '';
  check(
    s,
    'after the retry the saved record has both readings',
    JSON.parse(second).readings === 2,
    second.slice(0, 60),
  );
}

// ---------- main ----------

async function main() {
  const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (chromePath === undefined) throw new Error('Chrome not found; set CHROME_PATH');
  const started = Date.now();
  await buildAll();
  oracle = await import(pathToFileURL(join(ROOT, '.tmp', 'lib', 'core.js')).href);
  // The bundle must still point at the SDK this test serves.
  const scripts = readdirSync(join(ROOT, 'dist', 'assets')).filter((name) => name.endsWith('.js'));
  if (!readFileSync(join(ROOT, 'dist', 'assets', scripts[0]), 'utf8').includes(SDK_URL))
    throw new Error('the bundle no longer references the SDK URL this test serves');

  let sdkInfo = null;
  try {
    sdkInfo = await loadSdk();
  } catch (error) {
    process.stderr.write(`SDK not available (${error.message}); platform scenarios are skipped\n`);
  }
  sdk = sdkInfo?.served ?? null;

  server = await startServer(join(ROOT, 'dist'));
  const chrome = await launchChrome(chromePath);
  const conn = await connect(chrome.port);
  const results = [];
  const desktop = { width: 1280, height: 800, scale: 1, mobile: false };
  const phone = { width: 390, height: 844, scale: 2, mobile: true };
  const needsSdk = (s) => check(s, 'SDK available', sdk !== null, 'skipped: the SDK could not be fetched');
  const run = async (name, title, options, flow) => {
    if (!wanted(name)) return;
    process.stdout.write(`· ${name} … `);
    const s = await withPage(conn, name, title, options, flow);
    const failed = s.checks.filter((c) => !c.ok).length;
    process.stdout.write(
      `${s.checks.length - failed}/${s.checks.length} checks${failed ? `, ${failed} FAILED` : ''}\n`,
    );
    for (const c of s.checks.filter((c) => !c.ok))
      process.stdout.write(`    ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}\n`);
    results.push(s);
  };

  try {
    await run('web-desktop', 'Open web, 1280 × 800', { viewport: desktop }, webFlow);
    await run('web-mobile', 'Open web, 390 × 844 phone', { viewport: phone }, webFlow);
    await run(
      'toy-restore',
      'Toy host: request budget, boards, cloud restore',
      { viewport: phone },
      async (page, s) => {
        if (needsSdk(s)) {
          await toyFlow(page, s, { app: false });
          await toyRestore(page, s);
        }
      },
    );
    await run(
      'toy-read-failure',
      'Toy host: a refused startup read',
      { viewport: phone },
      async (page, s) => {
        if (needsSdk(s)) await toyReadFailure(page, s);
      },
    );
    await run(
      'toy-app',
      'Toy host, app channel (BiliApp agent, no native bridge)',
      { viewport: phone, userAgent: APP_UA },
      async (page, s) => {
        if (needsSdk(s)) await toyFlow(page, s, { app: true });
      },
    );
  } finally {
    conn.close();
    await server.close();
    await chrome.close();
  }

  const failed = results.flatMap((s) => s.checks.filter((c) => !c.ok)).length;
  const total = results.reduce((sum, s) => sum + s.checks.length, 0);
  const dist = measureDist();
  const report = {
    ranAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    chrome: chromePath,
    sdk: sdkInfo === null ? null : { bytes: sdkInfo.bytes, sha256: sdkInfo.sha256 },
    dist,
    scenarios: results,
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  const totals = dist.reduce((acc, file) => ({ bytes: acc.bytes + file.bytes, gzip: acc.gzip + file.gzip }), {
    bytes: 0,
    gzip: 0,
  });
  process.stdout.write(
    `\n${total - failed}/${total} checks passed in ${Math.round(report.durationMs / 1000)} s. `,
  );
  process.stdout.write(
    `Package: ${dist.length} files, ${(totals.bytes / 1024).toFixed(1)} kB (${(totals.gzip / 1024).toFixed(1)} kB gzip). Report: tools/e2e/out/report.json\n`,
  );
  process.exitCode = failed === 0 && total > 0 ? 0 : 1;
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
