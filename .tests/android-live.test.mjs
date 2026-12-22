import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import vm from 'node:vm';

const pluginDir = path.resolve(import.meta.dirname, '..', 'android-live');
const read = (file) => fs.readFileSync(path.join(pluginDir, file), 'utf8');
const manifest = JSON.parse(read('ghost.json'));
const { ROWS, LOCALES } = createRequire(import.meta.url)(path.join(pluginDir, 'i18n.js'));

const CJK = /[\u4e00-\u9fff]/;
const SCRIPTS = ['task.js', 'viewer.js', 'node/worker.cjs', 'node/wireless.cjs', 'node/transfer.cjs', 'node/recorder.cjs'];

function textsInCode() {
  const texts = new Set();
  for (const file of SCRIPTS) {
    for (const [, text] of read(file).matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) if (CJK.test(text)) texts.add(text);
  }
  for (const file of ['task.html', 'viewer.html']) {
    const html = read(file);
    for (const [, text] of html.matchAll(/>([^<]+)</g)) if (CJK.test(text)) texts.add(text.trim());
    for (const [, text] of html.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]+)"/g)) if (CJK.test(text)) texts.add(text);
  }
  return texts;
}

test('every interface text is translated into every language, and no translation is left over', () => {
  const keys = new Set(ROWS.map(([key]) => key));
  assert.equal(keys.size, ROWS.length, 'duplicate rows');
  const used = textsInCode();
  assert.deepEqual([...used].filter((text) => !keys.has(text)), [], 'texts without a row in i18n.js');
  assert.deepEqual([...keys].filter((text) => !used.has(text)), [], 'rows nothing uses');
  const placeholders = (text) => (text.match(/\{\d\}/g) ?? []).sort().join();
  for (const row of ROWS) {
    assert.equal(row.length, LOCALES.length, row[0]);
    for (const text of row) {
      assert.ok(text.trim(), row[0]);
      assert.equal(placeholders(text), placeholders(row[0]), `${row[0]} → ${text}`);
    }
    assert.doesNotMatch(row[LOCALES.indexOf('en')], CJK, row[0]);
  }
});

test('interface texts reach the user through t(), never as raw template literals', () => {
  for (const file of SCRIPTS) {
    const code = read(file).split('\n').filter((line) => !/^\s*(?:\/\/|\*)/.test(line)).join('\n');
    assert.doesNotMatch(code, /`[^`\n]*[\u4e00-\u9fff][^`\n]*`/, file);
  }
  assert.doesNotMatch(read('main.js'), CJK);
});

test('nothing shadows the translator t', () => {
  const shadows = [
    /\b(?:let|const|var)\s+t\b/,
    /\b(?:let|const|var)\s+\[[^\]]*\bt\b/,
    /[(,]\s*t\s*(?:,[^()]*)?\)\s*(?:=>|\{)/,
    /\bt\s*=>/,
  ];
  for (const file of SCRIPTS) {
    read(file).split('\n').forEach((line, i) => {
      assert.ok(!shadows.some((shadow) => shadow.test(line)), `${file}:${i + 1}: ${line.trim()}`);
    });
  }
});

// main.js in a simulated host: each tool call ends in the Node methods it asked for and a reply.
async function callTool(tool, args, { uiLocale = 'ja' } = {}) {
  const requests = [];
  const replies = [];
  let onMessage;
  const context = vm.createContext({
    BroadcastChannel: class { postMessage() {} },
    cindy: {
      node: {
        request: async ({ method, params }) => {
          requests.push({ method, params });
          if (method === 'android/hold') return { ok: true, result: { running: false } };
          return { ok: true, result: { viewerUrl: 'http://127.0.0.1:1/viewer', serial: 's1' } };
        },
      },
      request: async () => ({ ok: true, context: { region: 'cn', locale: 'en', uiLocale } }),
      taskView: async () => ({ ok: true }),
      send: async (message) => { replies.push(message); },
      onHostMessage: (handler) => { onMessage = handler; },
    },
  });
  vm.runInContext(read('main.js'), context);
  await onMessage({ type: 'tool-call', callId: 'c1', tool, args });
  return { requests: requests.filter(({ method }) => method !== 'android/hold'), reply: replies.at(-1) };
}

test('every declared tool and action is handled and passes the host language on', async () => {
  for (const tool of manifest.tools) {
    const actions = tool.parameters.properties.action?.enum ?? [undefined];
    for (const action of actions) {
      const { requests, reply } = await callTool(tool.name, action ? { action } : {});
      assert.equal(reply.ok, true, `${tool.name} ${action ?? ''}: ${reply.message}`);
      assert.equal(requests.length, 1, tool.name);
      assert.equal(requests[0].params.locale, 'ja', tool.name);
    }
  }
  const { requests, reply } = await callTool('wifi', { action: 'reboot' });
  assert.equal(reply.errorCode, 'UNKNOWN_TOOL');
  assert.deepEqual(requests, []);
});

test('wifi and record_screen actions reach their own worker methods', async () => {
  const method = async (tool, args) => (await callTool(tool, args)).requests[0];
  assert.equal((await method('wifi', { action: 'connect', address: '192.0.2.1:5555' })).method, 'android/wifi_connect');
  assert.equal((await method('wifi', { action: 'disconnect', address: '192.0.2.1:5555' })).params.address, '192.0.2.1:5555');
  assert.equal((await method('wifi', { action: 'show_pairing' })).method, 'android/show_wifi');
  assert.equal((await method('record_screen', { action: 'start' })).params.action, 'start');
  assert.equal((await method('record_screen', { action: 'stop' })).params.action, 'stop');
});

const FAKE_ADB = `#!${process.execPath}
const args = process.argv.slice(2);
const line = args.join(' ');
if (args[0] === 'devices') process.stdout.write('List of devices attached\\n' + (process.env.FAKE_PHONES || ''));
else if (line.includes('wm size')) process.stdout.write('Physical size: 1080x2400\\n');
else if (line.includes('ro.serialno')) process.stdout.write('HW1\\nPhone One\\n\\n');
else if (line.includes('AndroidLiveSim')) process.stdout.write('{"sims":[]}\\n');
`;

async function withWorker(env, run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'android-live-test-'));
  const adb = path.join(home, 'adb');
  fs.writeFileSync(adb, FAKE_ADB, { mode: 0o755 });
  const child = spawn(process.execPath, [path.join(pluginDir, 'node/worker.cjs')], {
    env: { ...process.env, HOME: home, ADB_PATH: adb, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  let nextId = 0;
  const request = (method, params) => new Promise((resolve) => {
    nextId += 1;
    waiting.set(nextId, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: nextId, method, params })}\n`);
  });
  try {
    await run(request);
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('one phone on USB and Wi-Fi is listed once, on USB', { skip: process.platform === 'win32' }, async () => {
  const phones = '192.0.2.1:5555 device model:Phone\nHW1 device usb:1-1 model:Phone\n';
  await withWorker({ FAKE_PHONES: phones }, async (request) => {
    const { result } = await request('android/devices', { locale: 'en' });
    assert.equal(result.devices.length, 1);
    assert.equal(result.devices[0].serial, 'HW1');
    assert.equal(result.devices[0].label, 'Phone One');
    assert.deepEqual(result.devices[0].wifiSerials, ['192.0.2.1:5555']);
  });
});

test('worker errors follow the host language, and unknown languages get English', { skip: process.platform === 'win32' }, async () => {
  await withWorker({}, async (request) => {
    const message = async (locale) => (await request('android/start', { locale })).error.message;
    assert.match(await message('zh-TW'), /找不到已授權連線的 Android 裝置/);
    assert.match(await message('zh-CN'), /找不到已授权连接的 Android 设备/);
    assert.match(await message('ko'), /승인된 Android 기기/);
    assert.match(await message('fr'), /No authorized Android device/);
  });
});

test('the local page needs the token, and the viewer gets the host language', { skip: process.platform === 'win32' }, async () => {
  await withWorker({}, async (request) => {
    const { result } = await request('android/viewer_url', { locale: 'zh-TW' });
    const url = new URL(result.viewerUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.searchParams.get('lang'), 'zh-TW');
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(new URL('/i18n.js', url))).status, 200);
    assert.equal((await fetch(new URL('/viewer', url))).status, 403);
    assert.equal((await fetch(new URL('/upload?name=a.txt', url), { method: 'POST', body: 'x' })).status, 403);
    assert.equal((await fetch(new URL('/node/worker.cjs', url))).status, 404);
  });
});

test('a malformed request is refused and leaves the worker running', { skip: process.platform === 'win32' }, async () => {
  await withWorker({}, async (request) => {
    const { result } = await request('android/viewer_url', { locale: 'en' });
    const { port } = new URL(result.viewerUrl);
    const send = (text) => new Promise((resolve, reject) => {
      let reply = '';
      const socket = net.connect(Number(port), '127.0.0.1', () => socket.write(text));
      socket.on('data', (chunk) => { reply += chunk; });
      socket.on('close', () => resolve(reply));
      socket.on('error', reject);
    });
    assert.match(await send('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400/);
    assert.match(await send('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'), /^HTTP\/1\.1 403/);
    assert.equal((await fetch(result.viewerUrl)).status, 200);
  });
});

test('an install that times out points at the prompt on the phone', async () => {
  const require = createRequire(import.meta.url);
  const { createTransfer } = require(path.join(pluginDir, 'node/transfer.cjs'));
  require(path.join(pluginDir, 'i18n.js')).setLocale('en');
  const install = (error) => createTransfer({ execAdb: async () => { throw error; } }).send('s1', '/tmp/a.apk', 'a.apk');
  await assert.rejects(install(Object.assign(new Error('Command failed: adb install'), { killed: true })), /timed out/i);
  await assert.rejects(install(new Error('Failure [INSTALL_FAILED_OTHER]')), /INSTALL_FAILED_OTHER/);
});

test('bundled third-party files are the releases named in THIRD-PARTY-LICENSES.txt', () => {
  const licenses = read('THIRD-PARTY-LICENSES.txt');
  for (const file of ['bin/scrcpy-server', 'node/vendor/mediabunny.cjs']) {
    const sha256 = createHash('sha256').update(fs.readFileSync(path.join(pluginDir, file))).digest('hex');
    assert.ok(licenses.includes(`File: ${file}`), file);
    assert.ok(licenses.includes(sha256), `${file} changed; update THIRD-PARTY-LICENSES.txt`);
  }
});
