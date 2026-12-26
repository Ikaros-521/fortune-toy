// One browser tab, wrapped for the scenarios: real mouse clicks, evaluation in the page (or in
// the Toy iframe), screenshots, and a log of everything the page did wrong.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sleep } from './cdp.mjs';

export const FRAME = "document.getElementById('toy')";

export const sel = (testid) => `[data-testid=${JSON.stringify(testid)}]`;

/** Bounds of an element in top-level viewport pixels. */
const BOX = `(function () {
  var F = FRAME_EXPR;
  var el = DOC_EXPR.querySelector(SELECTOR_EXPR);
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  var r = el.getBoundingClientRect();
  var fx = 0;
  var fy = 0;
  if (F) {
    var fr = F.getBoundingClientRect();
    fx = fr.left;
    fy = fr.top;
  }
  return { x: fx + (r.left + r.right) / 2, y: fy + (r.top + r.bottom) / 2, w: r.width, h: r.height };
})()`;

export class PageSession {
  constructor(session, origin, name) {
    this.session = session;
    this.origin = origin;
    this.name = name;
    this.problems = [];
    this.notes = [];
    /** Every request the page made to the intercepted origin, in order. */
    this.intercepted = [];
  }

  send(method, params) {
    return this.session.send(method, params);
  }

  /**
   * Opens the tab. `served` maps one URL on an external origin to local bytes — used to hand the
   * game the real SDK script without the network — and blocks every other URL on that origin.
   */
  async open({ width, height, scale = 1, mobile = false, userAgent = null, served = null }) {
    const on = this.session.on;
    on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      const d = exceptionDetails.exception?.description ?? exceptionDetails.text;
      this.problems.push(`exception: ${String(d).split('\n')[0]} @ ${exceptionDetails.url ?? ''}`);
    });
    on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error') this.problems.push(`console: ${entry.text} @ ${entry.url ?? ''}`);
      this.notes.push(`${entry.level}: ${entry.text}`);
    });
    on('Network.loadingFailed', (event) => {
      if (!event.canceled)
        this.problems.push(`request failed: ${event.errorText} (${event.blockedReason ?? ''})`);
    });
    on('Network.responseReceived', ({ response }) => {
      if (response.status >= 400) this.problems.push(`http ${response.status}: ${response.url}`);
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Network.enable');
    if (userAgent !== null) await this.send('Emulation.setUserAgentOverride', { userAgent });
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: scale,
      mobile,
    });
    await this.send('Emulation.setTouchEmulationEnabled', {
      enabled: mobile,
      maxTouchPoints: mobile ? 5 : 1,
    });
    this.viewport = { width, height, scale, mobile };
    // A poster download on the open web must not land anywhere on disk.
    await this.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    if (served !== null) {
      const { origin, url, body, contentType } = served;
      on('Fetch.requestPaused', ({ requestId, request }) => {
        this.intercepted.push(request.url);
        const reply =
          request.url === url
            ? this.send('Fetch.fulfillRequest', {
                requestId,
                responseCode: 200,
                responseHeaders: [{ name: 'content-type', value: contentType }],
                body,
              })
            : this.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        reply.catch(() => {});
      });
      await this.send('Fetch.enable', {
        patterns: [{ urlPattern: `${origin}/*`, requestStage: 'Request' }],
      });
    }
  }

  async clearStorage() {
    await this.send('Storage.clearDataForOrigin', {
      origin: this.origin,
      storageTypes: 'local_storage',
    });
  }

  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"', { timeout: 15000 });
  }

  /** Evaluates in the top page. Throws on a page-side exception. */
  async eval(expression) {
    const out = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (out.exceptionDetails) {
      const text = out.exceptionDetails.exception?.description ?? out.exceptionDetails.text;
      throw new Error(`page error: ${String(text).split('\n')[0]}`);
    }
    return out.result.value;
  }

  /**
   * Evaluates `body` with `D` bound to the document under test and `W` to its window: the Toy
   * iframe's when `frame` is set, the top page's otherwise.
   */
  probe(body, frame = false) {
    const scoped = `var F = ${frame ? FRAME : 'null'}; var D = ${frame ? 'F.contentDocument' : 'document'}; var W = ${frame ? 'F.contentWindow' : 'window'};`;
    return this.eval(`(function () { ${scoped} ${body} })()`);
  }

  /** Polls until `body` evaluates truthy; `D` and `W` are bound as in `probe`. */
  async waitFor(body, { frame = false, timeout = 8000, label = body } = {}) {
    const started = Date.now();
    for (;;) {
      const value = await this.probe(`return !!(${body});`, frame).catch(() => false);
      if (value) return;
      if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
      await sleep(50);
    }
  }

  async text(testid, frame = false) {
    return this.probe(
      `var el = D.querySelector(${JSON.stringify(sel(testid))}); return el ? el.textContent.trim() : null;`,
      frame,
    );
  }

  /** Centre of an element in top-level viewport coordinates, after scrolling it into view. */
  rect(testid, frame = false) {
    return this.eval(
      BOX.replace('FRAME_EXPR', frame ? FRAME : 'null')
        .replace('DOC_EXPR', frame ? 'F.contentDocument' : 'document')
        .replace('SELECTOR_EXPR', JSON.stringify(sel(testid))),
    );
  }

  /** A real click from the browser's input pipeline, on an element found by test id. */
  async click(testid, frame = false) {
    const started = Date.now();
    const locate = async () => {
      for (;;) {
        const box = await this.rect(testid, frame);
        if (box !== null) return box;
        if (Date.now() - started > 8000) throw new Error(`no element ${testid} to click`);
        await sleep(50);
      }
    };
    // Wait for the entrance animation to settle so the click lands where the element ends up.
    let last = await locate();
    let stable = 0;
    while (stable < 3) {
      const next = await locate();
      stable = Math.abs(next.y - last.y) < 0.5 && Math.abs(next.x - last.x) < 0.5 ? stable + 1 : 0;
      last = next;
      await sleep(40);
    }
    const { x, y } = last;
    const pressedAt = Date.now();
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(60);
    return { ...last, pressedAt };
  }

  /**
   * Saves a PNG. With `fullPage`, the viewport is grown to the content height for one frame. A
   * screen takes 0.32 s to rise into place, so every shot waits for it to settle first.
   */
  async screenshot(file, { frame = false, fullPage = true } = {}) {
    mkdirSync(dirname(file), { recursive: true });
    const { width, height, scale, mobile } = this.viewport;
    const metrics = { width, height, deviceScaleFactor: scale, mobile };
    await sleep(450);
    let grown = false;
    if (fullPage) {
      let contentHeight = await this.probe('return Math.ceil(D.documentElement.scrollHeight);', frame);
      if (frame) {
        // An iframe that fills its host scrolls inside itself. Let it grow to its content so the
        // host can be made tall enough to hold it; viewport units inside follow the element.
        await this.eval(`${FRAME}.style.height = '${Math.max(contentHeight, height)}px'; true;`);
        await sleep(80);
        contentHeight = await this.probe('return Math.ceil(D.documentElement.scrollHeight);', frame);
      }
      await this.send('Emulation.setDeviceMetricsOverride', {
        ...metrics,
        height: Math.min(Math.max(contentHeight, height), 6000),
      });
      await sleep(120);
      grown = true;
    }
    const shot = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
    if (grown) {
      await this.send('Emulation.setDeviceMetricsOverride', metrics);
      if (frame) await this.eval(`${FRAME}.style.height = ''; true;`);
      await sleep(80);
    }
    return file;
  }

  /** Layout facts the scenarios assert on: overflow, undersized controls, grid columns, screen. */
  layout(frame = false, gridTestId = null) {
    return this.probe(
      `return (function () {
        var vw = W.innerWidth;
        var overflowing = [];
        var smallest = null;
        var tallest = 0;
        D.querySelectorAll('button, a').forEach(function (el) {
          var r = el.getBoundingClientRect();
          if (r.width === 0) return;
          if (r.right > vw + 0.5 || r.left < -0.5) {
            overflowing.push((el.dataset.testid || el.className) + ':' + Math.round(r.left) + '-' + Math.round(r.right));
          }
          var side = Math.min(r.width, r.height);
          if (el.dataset.testid && (smallest === null || side < smallest)) smallest = side;
          if (el.dataset.testid && r.height > tallest) tallest = r.height;
        });
        var columns = [];
        var cell = null;
        if (GRID_EXPR) {
          var lefts = new Set();
          D.querySelectorAll(GRID_EXPR + ' > *').forEach(function (el) {
            lefts.add(Math.round(el.getBoundingClientRect().left));
            cell = el.getBoundingClientRect();
          });
          columns = Array.from(lefts);
        }
        return {
          viewportWidth: vw,
          scrollWidth: D.documentElement.scrollWidth,
          overflowing: overflowing,
          smallestControl: smallest,
          tallestControl: tallest,
          gridColumns: columns.length,
          cell: cell ? { w: Math.round(cell.width), h: Math.round(cell.height) } : null,
          screen: (D.querySelector('.screen') || {}).dataset ? D.querySelector('.screen').dataset.testid : null,
        };
      })()`.replaceAll('GRID_EXPR', gridTestId ? `'[data-testid="${gridTestId}"]'` : 'null'),
      frame,
    );
  }

  /** The local record as the page stored it. */
  save() {
    return this.eval(`JSON.parse(localStorage.getItem('pf_save_v1') || 'null')`);
  }
}
