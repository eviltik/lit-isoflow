/**
 * Browser smoke test: loads the built demo in headless Chrome and checks what
 * the unit tests cannot reach — the component mounted in a real DOM.
 *
 * It exists because of two things a green `pnpm run check` let through: a
 * bundler upgrade that left every demo crashing on load, and a day of changes
 * to the component (pan, pulse, zoom) with no automated test at all.
 *
 * No dependency: Chrome is driven over the DevTools protocol with Node's own
 * `fetch` and `WebSocket`.
 *
 *   pnpm run test:e2e            # builds the demo first
 *   CHROME_BIN=/path/to/chrome   # defaults to `google-chrome`
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

import { MAX_MODEL_ELEMENTS } from '../src/config.js';

const ROOT = resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const until = async (probe, { timeoutMs = 15000, what }) => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }

  throw new Error(`Timed out waiting for ${what}`);
};

// ---------- the demo, served from its build ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

/**
 * A static server for dist-demo/, in this process. `vite preview` would do,
 * but it is one more child to keep track of, and Vite 8 refuses to start a
 * second preview of a project while a first one — an orphan of a crashed
 * run, say — is still alive.
 */
const serveDemo = async () => {
  const root = join(ROOT, 'dist-demo');

  if (!existsSync(join(root, 'index.html'))) {
    throw new Error('dist-demo/ is missing: run `pnpm run build:demo` first');
  }

  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const file = join(root, path.endsWith('/') ? `${path}index.html` : path);

    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream'
    });
    response.end(readFileSync(file));
  });

  await new Promise((done) => server.listen(0, '127.0.0.1', done));

  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    }
  };
};

// ---------- Chrome, over the DevTools protocol ----------

const launchChrome = async () => {
  const profile = mkdtempSync(join(tmpdir(), 'lit-isoflow-e2e-'));
  const chrome = spawn(
    process.env.CHROME_BIN || 'google-chrome',
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1400,900',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      // CI runners forbid the user namespaces Chrome's sandbox needs, and
      // give /dev/shm too little room for it.
      ...(process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  // Whatever happens next, do not leave a browser behind.
  process.once('exit', () => chrome.kill());

  // Kept for the day Chrome does not start: a bare timeout says nothing.
  let chromeErrors = '';
  chrome.stderr.on('data', (chunk) => {
    chromeErrors = (chromeErrors + chunk).slice(-4000);
  });
  let exitCode = null;
  chrome.once('exit', (code) => {
    exitCode = code ?? 'killed';
  });

  // Port 0 lets Chrome pick a free port; it writes the choice to this file.
  const portFile = join(profile, 'DevToolsActivePort');
  const debugPort = await until(
    () => {
      if (exitCode !== null) {
        throw new Error(`Chrome exited (${exitCode}) before starting`);
      }

      return existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0];
    },
    { timeoutMs: 60000, what: 'Chrome to start' }
  ).catch((error) => {
    throw new Error(`${error.message}\n${chromeErrors}`);
  });

  const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json());
  const socket = new WebSocket(
    targets.find((t) => t.type === 'page').webSocketDebuggerUrl
  );
  await new Promise((done) => socket.addEventListener('open', done, { once: true }));

  let lastId = 0;
  const pending = new Map();
  const exceptions = [];

  socket.addEventListener('message', (message) => {
    const data = JSON.parse(message.data);

    if (data.id) {
      pending.get(data.id)(data);
      pending.delete(data.id);
    } else if (data.method === 'Runtime.exceptionThrown') {
      const details = data.params.exceptionDetails;
      exceptions.push(details.exception?.description ?? details.text);
    }
  });

  const send = (method, params = {}) => {
    return new Promise((done) => {
      pending.set(++lastId, done);
      socket.send(JSON.stringify({ id: lastId, method, params }));
    });
  };

  await send('Page.enable');
  await send('Runtime.enable');

  /** Runs a function in the page and returns what it returns (awaited). */
  const run = async (fn, ...args) => {
    const { result } = await send('Runtime.evaluate', {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true
    });

    if (result.exceptionDetails) {
      const { exception, text } = result.exceptionDetails;
      throw new Error(`In the page: ${exception?.description ?? text}`);
    }

    return result.result.value;
  };

  /** Opens a page and waits for it to settle; returns the exceptions it threw. */
  const open = async (url) => {
    exceptions.length = 0;
    await send('Page.navigate', { url });
    await until(
      () =>
        run(() => document.readyState === 'complete').then(
          (ready) => ready,
          () => false
        ),
      { what: `${url} to load` }
    );
    // Module scripts and the component's first render come after `load`.
    await sleep(700);

    return [...exceptions];
  };

  const stop = async () => {
    // Ask Chrome to close rather than kill it: killed, its child processes
    // keep writing to the profile for a moment and the removal races them.
    const exited = new Promise((done) => chrome.once('exit', done));
    send('Browser.close');
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };

  return { run, open, stop };
};

// ---------- the checks ----------

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check('every demo page loads without an exception', async ({ page, origin }) => {
  for (const path of ['', 'editor/', 'stress/', 'pulse/']) {
    const exceptions = await page.open(`${origin}/${path}`);
    assert.deepEqual(exceptions, [], `${path || 'index'} threw on load`);
  }

  for (const path of ['editor/', 'pulse/']) {
    await page.open(`${origin}/${path}`);
    const nodes = await page.run(() => {
      const diagram = document.querySelector('lit-isoflow');
      return diagram.shadowRoot.querySelectorAll('img').length;
    });
    assert.ok(nodes > 0, `${path} renders no icon`);
  }
});

check(
  'a lost mouseup does not leave the scene panning (#11)',
  async ({ page, origin }) => {
    await page.open(`${origin}/editor/`);

    const result = await page.run(async () => {
      const diagram = document.querySelector('lit-isoflow');
      diagram.editorMode = 'EXPLORABLE_READONLY';
      await diagram.updateComplete;

      const box = diagram.getBoundingClientRect();
      const at = (dx, buttons) => ({
        bubbles: true,
        composed: true,
        clientX: box.left + box.width / 2 + dx,
        clientY: box.top + box.height / 2,
        buttons
      });
      const scroll = () => ({ ...diagram._scroll });

      // A real pan first: the press is seen, and dragging moves the scene.
      const start = scroll();
      diagram.dispatchEvent(new MouseEvent('mousedown', at(0, 1)));
      diagram.dispatchEvent(new MouseEvent('mousemove', at(20, 1)));
      diagram.dispatchEvent(new MouseEvent('mousemove', at(60, 1)));
      const dragged = scroll();
      const armed = diagram._mouse.mousedown !== null;

      // The mouseup never comes (a native drag swallowed it). The next move
      // carries no button: the component must let go.
      diagram.dispatchEvent(new MouseEvent('mousemove', at(100, 0)));
      const released = diagram._mouse.mousedown === null;
      const afterRelease = scroll();
      diagram.dispatchEvent(new MouseEvent('mousemove', at(300, 0)));

      return { start, dragged, armed, released, afterRelease, end: scroll() };
    });

    assert.ok(result.armed, 'the press was not seen');
    assert.notDeepEqual(result.dragged, result.start, 'dragging did not pan');
    assert.ok(result.released, 'a move with no button held left the press armed');
    assert.deepEqual(result.end, result.afterRelease, 'the scene kept panning');
  }
);

check(
  'pulse(): removes itself, adds up to a cap, streams until stopPulse (#13)',
  async ({ page, origin }) => {
    await page.open(`${origin}/pulse/`);

    const result = await page.run(async () => {
      const diagram = document.querySelector('lit-isoflow');
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      const comets = (selector = '.connector-pulse') => {
        return diagram.shadowRoot.querySelectorAll(selector).length;
      };

      let modelUpdates = 0;
      diagram.addEventListener('model-updated', () => modelUpdates++);

      diagram.pulse('no-such-connector');
      await diagram.updateComplete;
      const unknown = comets();

      diagram.pulse('req', { durationMs: 150 });
      await diagram.updateComplete;
      const inFlight = comets();
      const plainLayers = comets('.connector-pulse polyline');

      diagram.pulse('api1', { durationMs: 150, glow: true });
      await diagram.updateComplete;
      const glowLayers = comets('.connector-pulse polyline') - plainLayers;

      await wait(700);
      const afterTrip = comets();

      for (let i = 0; i < 9; i++) diagram.pulse('sql', { durationMs: 60000 });
      await diagram.updateComplete;
      const capped = comets();

      diagram.pulse('job', { durationMs: 150, repeat: true });
      diagram.pulse('job', { durationMs: 150, repeat: true });
      await diagram.updateComplete;
      await wait(600);
      const streaming = comets('.connector-pulse.flow');

      diagram.stopPulse('job');
      await diagram.updateComplete;
      const afterStopOne = comets('.connector-pulse.flow');

      diagram.stopPulse();
      await diagram.updateComplete;
      const afterStopAll = comets();

      // model-updated is debounced by 250 ms: give it time to not fire.
      await wait(400);

      return {
        unknown,
        inFlight,
        plainLayers,
        glowLayers,
        afterTrip,
        capped,
        streaming,
        afterStopOne,
        afterStopAll,
        modelUpdates
      };
    });

    assert.deepEqual(result, {
      unknown: 0,
      inFlight: 1,
      plainLayers: 3, // tail, body, head
      glowLayers: 6, // three halo strokes more
      afterTrip: 0,
      capped: 4,
      streaming: 1, // a second repeat replaces the first
      afterStopOne: 0,
      afterStopAll: 0,
      modelUpdates: 0
    });
  }
);

check(
  'zoom glides on a light scene and jumps on a heavy one (#19)',
  async ({ page, origin }) => {
    await page.open(`${origin}/editor/`);

    const light = await page.run(async () => {
      const diagram = document.querySelector('lit-isoflow');
      diagram.zoomIn();
      await diagram.updateComplete;

      return diagram.shadowRoot
        .querySelector('.container')
        .classList.contains('animated');
    });
    assert.ok(light, 'a five-node scene should keep its zoom transition');

    await page.open(`${origin}/stress/`);

    const heavy = await page.run(async () => {
      const $ = (id) => document.getElementById(id);
      const diagram = document.querySelector('lit-isoflow');
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));

      $('count').value = 1500;
      $('run').click();
      for (let i = 0; i < 600 && ($('run').disabled || $('results').hidden); i++) {
        await wait(100);
      }

      // fit() has put every node on screen; one step out keeps them there.
      diagram.zoomOut();
      await diagram.updateComplete;
      const root = diagram.shadowRoot;

      return {
        animated: root.querySelector('.container').classList.contains('animated'),
        nodes: root.querySelectorAll('.node').length,
        icons: root.querySelectorAll('.node img').length
      };
    });

    assert.equal(
      heavy.animated,
      false,
      '1 500 nodes on screen should zoom without gliding'
    );
    assert.equal(heavy.nodes, 1500, 'every node should be mounted');
    assert.equal(heavy.icons, 1500, 'every node should have found its icon');
  }
);

check(
  'an invalid model paints its error, fires model-error, and recovers',
  async ({ page, origin }) => {
    await page.open(`${origin}/editor/`);

    const result = await page.run(async () => {
      const diagram = document.querySelector('lit-isoflow');
      const good = diagram.model;
      const errors = [];
      diagram.addEventListener('model-error', (event) => {
        errors.push(event.detail.error.issues.map((issue) => issue.path.join('.')));
      });

      diagram.model = { ...good, title: 5 };
      await diagram.updateComplete;
      const painted = diagram.shadowRoot.querySelector('.error')?.textContent.trim();

      diagram.model = good;
      await diagram.updateComplete;

      return {
        errors,
        painted,
        recovered: diagram.shadowRoot.querySelectorAll('img').length > 0
      };
    });

    assert.deepEqual(result.errors, [['title']]);
    assert.match(result.painted, /title/);
    assert.ok(result.recovered, 'a valid model after an invalid one should render');
  }
);

check(
  'a model over the size limit is refused at once, a long error is painted short',
  async ({ page, origin }) => {
    await page.open(`${origin}/editor/`);

    const result = await page.run(async (limit) => {
      const diagram = document.querySelector('lit-isoflow');
      const good = diagram.model;
      const issues = [];
      diagram.addEventListener('model-error', (event) => {
        issues.push(event.detail.error.issues.length);
      });
      const painted = () => {
        return diagram.shadowRoot.querySelector('.error')?.textContent.trim();
      };

      // Eight million junk entries: the kind of model that took a tab down.
      const started = Date.now();
      diagram.model = { ...good, items: new Array(8e6).fill(0) };
      await diagram.updateComplete;
      const oversized = { ms: Date.now() - started, painted: painted() };

      // Within the limit, wrong everywhere.
      diagram.model = { ...good, items: new Array(limit).fill({}) };
      await diagram.updateComplete;
      const junk = painted();

      diagram.model = good;
      await diagram.updateComplete;

      return {
        issues,
        oversized,
        junk,
        recovered: diagram.shadowRoot.querySelectorAll('img').length > 0
      };
    }, MAX_MODEL_ELEMENTS);

    assert.equal(result.issues[0], 1, 'an oversized list is one issue');
    assert.match(result.oversized.painted, new RegExp(`<=${MAX_MODEL_ELEMENTS} items`));
    assert.ok(
      result.oversized.ms < 1000,
      `refusing an oversized model took ${Math.round(result.oversized.ms)} ms`
    );

    assert.equal(result.issues[1], 101, 'a list stops after a hundred issues');
    assert.match(result.junk, /… \+96$/, 'the painted error counts what it leaves out');
    assert.ok(result.junk.length < 600, `painted ${result.junk.length} characters`);
    assert.ok(result.recovered, 'a valid model after a refused one should render');
  }
);

check('exportPng() and exportSvg() still produce an image', async ({ page, origin }) => {
  await page.open(`${origin}/editor/`);

  const result = await page.run(async () => {
    const diagram = document.querySelector('lit-isoflow');
    const png = await diagram.exportPng();
    const svg = diagram.exportSvg();

    return {
      png: { width: png.width, height: png.height, bytes: png.blob.size },
      svg: { width: svg.width, height: svg.height, starts: svg.svg.slice(0, 4) }
    };
  });

  assert.ok(result.png.width > 0 && result.png.height > 0 && result.png.bytes > 1000);
  assert.ok(result.svg.width > 0 && result.svg.height > 0);
  assert.equal(result.svg.starts, '<svg');
});

// ---------- run ----------

const demo = await serveDemo();
const page = await launchChrome();
let failures = 0;

for (const { name, fn } of checks) {
  try {
    await fn({ page, origin: demo.origin });
    console.log(`✔ ${name}`);
  } catch (error) {
    failures++;
    console.log(`✖ ${name}\n  ${error.message.split('\n').join('\n  ')}`);
  }
}

await page.stop();
demo.stop();

console.log(`\n${checks.length - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
