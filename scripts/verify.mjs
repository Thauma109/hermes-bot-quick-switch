import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  console.error(`VERIFY FAIL: ${msg}`);
  process.exit(1);
}

// 1. JS syntax check
const pluginPath = path.join(root, 'plugin.js');
if (!fs.existsSync(pluginPath)) fail('Missing plugin.js');
execFileSync(process.execPath, ['--check', pluginPath], { stdio: 'inherit' });

// 2. Manifest check
const yamlPath = path.join(root, 'plugin.yaml');
if (!fs.existsSync(yamlPath)) fail('Missing plugin.yaml');
const manifest = {};
for (const line of fs.readFileSync(yamlPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.+?)\s*$/);
  if (m) manifest[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
for (const key of ['name', 'version', 'description', 'author', 'kind']) {
  if (!manifest[key]) fail(`plugin.yaml missing required field: ${key}`);
}
if (manifest.kind !== 'standalone') fail(`plugin.yaml kind must be standalone, got: ${manifest.kind}`);

// 3. Boot & Verify: load plugin.js with mocked host SDK, React, and minimal DOM
const effects = [];
const mocks = {
  '@hermes/plugin-sdk': `
    export const PALETTE_AREA = 'palette';
    export const TITLEBAR_AREAS = { center: 'titlebar.center' };
  `,
  'react': `
    export function useEffect(fn) { globalThis.__VERIFY_EFFECTS__.push(fn); }
  `,
  'react/jsx-runtime': `
    export function jsx(type, props) { return { type, props }; }
  `,
};
globalThis.__VERIFY_EFFECTS__ = effects;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(mocks, specifier)) {
      return { url: `verify-mock:${specifier}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('verify-mock:')) {
      const key = url.slice('verify-mock:'.length);
      return { format: 'module', source: mocks[key], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const clicked = [];
let hasOverlay = false;
let isHud = false;
const rosterRows = ['bot-1', 'bot-2', 'bot-3'].map((k) => ({
  getAttribute: (a) => (a === 'data-roster-key' ? k : null),
  click: () => clicked.push(k),
}));
const winListeners = [];

globalThis.document = {
  documentElement: {
    hasAttribute: (a) => (a === 'data-hud-window' ? isHud : false),
  },
  querySelector: (sel) => (hasOverlay && sel.includes('dialog') ? {} : null),
  querySelectorAll: (sel) => (sel === 'button[data-roster-key]' ? rosterRows : []),
};
globalThis.window = {
  addEventListener: (type, fn, opts) => winListeners.push({ type, fn, opts }),
  removeEventListener: (type, fn) => {
    const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn);
    if (idx >= 0) winListeners.splice(idx, 1);
  },
  requestAnimationFrame: () => 1,
};

const mod = await import(pathToFileURL(pluginPath).href);
const plugin = mod.default;
if (!plugin || plugin.id !== 'bot-quick-switch' || typeof plugin.register !== 'function') {
  fail('Invalid default plugin export');
}

const store = new Map();
const registrations = [];
plugin.register({
  storage: {
    get: (k, def) => (store.has(k) ? store.get(k) : def),
    set: (k, v) => store.set(k, v),
  },
  register: (entry) => registrations.push(entry),
});

const toggleReg = registrations.find((r) => r.area === 'palette');
const runtimeReg = registrations.find((r) => r.area === 'titlebar.center');
if (!toggleReg?.data?.run || !runtimeReg?.render) fail('Missing expected palette or runtime registration');

// Mount runtime
const vnode = runtimeReg.render();
vnode.type(vnode.props);
if (effects.length !== 1) fail(`Expected 1 useEffect hook, got ${effects.length}`);
const cleanup = effects[0]();
if (winListeners.length !== 1 || !winListeners[0].opts?.capture) {
  fail('Expected capture-phase keydown listener on window');
}

const onKeyDown = winListeners[0].fn;
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');
function makeEvent(overrides = {}) {
  let prevented = false;
  let stopped = false;
  return {
    code: 'Digit2',
    metaKey: isMac,
    ctrlKey: !isMac,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stopped = true; },
    get prevented() { return prevented; },
    get stopped() { return stopped; },
    ...overrides,
  };
}

// Guard 1: Normal shortcut switches to Bot #2 and intercepts event
const evOk = makeEvent();
onKeyDown(evOk);
if (clicked.at(-1) !== 'bot-2' || !evOk.prevented || !evOk.stopped) {
  fail('Shortcut Digit2 failed to activate bot-2 with preventDefault/stopImmediatePropagation');
}

// Guard 2: Blocking overlay stands down
hasOverlay = true;
const evOverlay = makeEvent({ code: 'Digit1' });
onKeyDown(evOverlay);
if (clicked.length !== 1 || evOverlay.prevented) fail('Failed to stand down when overlay is open');
hasOverlay = false;

// Guard 3: HUD mode stands down
isHud = true;
const evHud = makeEvent({ code: 'Digit1' });
onKeyDown(evHud);
if (clicked.length !== 1 || evHud.prevented) fail('Failed to stand down in HUD mode');
isHud = false;

// Guard 4: IME composing & extra modifiers stand down
for (const modCase of [{ isComposing: true }, { altKey: true }, { shiftKey: true }, { repeat: true }]) {
  const ev = makeEvent(modCase);
  onKeyDown(ev);
  if (clicked.length !== 1 || ev.prevented) fail(`Failed to ignore event with ${JSON.stringify(modCase)}`);
}

// Guard 5: Command Palette toggle disables shortcut cleanly
if (toggleReg.data.detail() !== 'On') fail('Expected initial toggle state On');
toggleReg.data.run();
if (toggleReg.data.detail() !== 'Off') fail('Expected toggle state Off after run()');
const evDisabled = makeEvent({ code: 'Digit3' });
onKeyDown(evDisabled);
if (clicked.length !== 1 || evDisabled.prevented) fail('Shortcut still fired while toggled Off');

// Clean unmount
cleanup?.();
if (winListeners.length !== 0) fail('Keydown listener leak after cleanup');

console.log(`VERIFY OK: syntax, manifest v${manifest.version}, shortcut activation, 4 safety guards, toggle & cleanup clean.`);
