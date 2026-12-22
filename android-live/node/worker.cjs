'use strict';

const readline = require('node:readline');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');

const { t, setLocale, currentLocale } = require('../i18n.js');

const execFileAsync = promisify(execFile);

const PKG_DIR = path.resolve(__dirname, '..');

// adb's native IOKit USB backend is killed by macOS (EXC_GUARD in IOUSBLib) on some
// Macs while enumerating devices. The libusb backend avoids that. The variable only
// matters when an adb command spawned here has to start the adb server; a server that
// is already running keeps its backend. An explicit user setting always wins.
if (process.platform === 'darwin' && process.env.ADB_LIBUSB === undefined) {
  process.env.ADB_LIBUSB = '1';
}

function sendJson(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + '\n');
  } catch {}
}

function logErr(msg) {
  try {
    process.stderr.write(`[android-live] ${msg}\n`);
  } catch {}
}

function findBinary(candidates, fallback) {
  for (const p of candidates) {
    if (!p) continue;
    try {
      fs.accessSync(p, fs.constants.R_OK);
      return p;
    } catch {}
  }
  return fallback;
}

const ADB_BIN = findBinary(
  [
    process.env.ADB_PATH,
    path.join(os.homedir(), 'Library/Android/sdk/platform-tools/adb'),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    path.join(os.homedir(), 'Android/Sdk/platform-tools/adb'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
  ],
  'adb'
);

const FFMPEG_BIN = findBinary(
  [
    process.env.FFMPEG_PATH,
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg'
  ],
  'ffmpeg'
);

// The bundled server must match SCRCPY_VERSION exactly (the server rejects other client
// versions), so it is preferred over any system scrcpy that may have been upgraded.
const SCRCPY_SERVER_PATH = findBinary(
  [
    process.env.SCRCPY_SERVER_PATH,
    path.join(PKG_DIR, 'bin', 'scrcpy-server'),
    '/opt/homebrew/opt/scrcpy/share/scrcpy/scrcpy-server',
    '/opt/homebrew/share/scrcpy/scrcpy-server',
    '/usr/local/opt/scrcpy/share/scrcpy/scrcpy-server',
    '/usr/local/share/scrcpy/scrcpy-server'
  ],
  ''
);

const SCRCPY_VERSION = '5.1';

function execAdb(args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    execFile(ADB_BIN, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') {
        reject(new Error(t('找不到 adb：請先在這台電腦安裝 Android SDK Platform-Tools（macOS 可以執行 brew install android-platform-tools），再重新連接')));
        return;
      }
      if (err) {
        reject(Object.assign(new Error((stderr || err.message || 'adb command failed').trim()), { stdout: String(stdout || ''), killed: err.killed === true }));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const sizeCache = new Map();

async function getScreenSize(serial) {
  if (sizeCache.has(serial)) return sizeCache.get(serial);
  try {
    const { stdout } = await execAdb(['-s', serial, 'shell', 'wm', 'size'], 5000);
    const override = stdout.match(/Override size:\s*(\d+)x(\d+)/i);
    const physical = stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    const m = override || physical;
    if (m) {
      const size = { width: Number(m[1]), height: Number(m[2]) };
      sizeCache.set(serial, size);
      return size;
    }
  } catch {}
  return { width: 1080, height: 2400 };
}

// ============================================================================
// Device names: a custom name set in the viewer wins, then the name the user gave the phone
// in its own settings, then the model code from adb.
// ============================================================================
const DEVICE_NAMES_FILE = process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'Android Live', 'device-names.json')
  : path.join(os.homedir(), '.config', 'android-live', 'device-names.json');
const DEVICE_NAME_MAX_LENGTH = 40;
const phoneInfoCache = new Map(); // adb serial -> { name, hwSerial }
// Custom names are keyed by the phone's hardware serial, so the same phone keeps its name over
// USB and Wi-Fi. For USB devices that is also the adb serial, which older names were keyed by.
let deviceAliases = null; // { [hardware serial]: custom name }, loaded on first use

function loadDeviceAliases() {
  if (deviceAliases) return deviceAliases;
  try {
    const data = JSON.parse(fs.readFileSync(DEVICE_NAMES_FILE, 'utf8'));
    deviceAliases = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (err) {
    if (err.code !== 'ENOENT') logErr(`cannot read ${DEVICE_NAMES_FILE}: ${err.message}`);
    deviceAliases = {};
  }
  return deviceAliases;
}

function aliasKey(serial) {
  const info = phoneInfoCache.get(serial);
  return (info && info.hwSerial) || serial;
}

// An empty name removes the custom name, so the phone's own name is shown again.
async function setDeviceAlias(serial, name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, DEVICE_NAME_MAX_LENGTH);
  const aliases = { ...loadDeviceAliases() };
  const key = aliasKey(serial);
  if (clean) aliases[key] = clean;
  else delete aliases[key];
  await fs.promises.mkdir(path.dirname(DEVICE_NAMES_FILE), { recursive: true });
  const tmp = `${DEVICE_NAMES_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(aliases, null, 2) + '\n');
  await fs.promises.rename(tmp, DEVICE_NAMES_FILE);
  deviceAliases = aliases;
}

// ============================================================================
// SIM cards: slot, carrier, phone number and ICCID of each active SIM, read on the phone by the
// helper dex (AndroidLiveSim) as the adb shell user. Many SIM cards do not store their own
// number, so a number can also be typed in the viewer. Typed numbers are keyed by the card's
// ICCID, so they follow the card into another phone; without an ICCID, by phone and slot.
// ============================================================================
const SIM_NUMBERS_FILE = path.join(path.dirname(DEVICE_NAMES_FILE), 'sim-numbers.json');
const SIM_NUMBER_MAX_LENGTH = 24;
const simCache = new Map(); // phone id -> Promise<{ sims, error }>
const simResults = new Map(); // phone id -> { sims, error } once the read has finished
let simNumbers = null; // { [ICCID or "phone id#slot"]: typed number }, loaded on first use

function loadSimNumbers() {
  if (simNumbers) return simNumbers;
  try {
    const data = JSON.parse(fs.readFileSync(SIM_NUMBERS_FILE, 'utf8'));
    simNumbers = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (err) {
    if (err.code !== 'ENOENT') logErr(`cannot read ${SIM_NUMBERS_FILE}: ${err.message}`);
    simNumbers = {};
  }
  return simNumbers;
}

function simNumberKey(phoneId, sim) {
  return sim.iccid || `${phoneId}#${sim.slot}`;
}

function readSimsOnPhone(serial) {
  return new Promise((resolve) => {
    const command = `CLASSPATH=${UI_HELPER_REMOTE} app_process / AndroidLiveSim`;
    execAdb(['-s', serial, 'push', UI_HELPER_DEX, UI_HELPER_REMOTE], 10000)
      .then(() => new Promise((done) => {
        execFile(ADB_BIN, ['-s', serial, 'shell', command], { timeout: 10000 }, (err, stdout, stderr) => {
          done({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
      }))
      .then(({ err, stdout, stderr }) => {
        // The helper reports its own failures as {"error": ...} with a non-zero exit code.
        const line = stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
        let result = null;
        try {
          result = line ? JSON.parse(line) : null;
        } catch {
          result = null;
        }
        if (result && Array.isArray(result.sims)) {
          resolve({ sims: result.sims, error: '' });
          return;
        }
        const reason = (result && result.error) || stderr.trim() || (err && err.message) || t('手機沒有回傳結果');
        logErr(`cannot read SIM cards of ${serial}: ${reason}`);
        resolve({ sims: [], error: t('讀不到 SIM 卡資訊：{0}', String(reason).slice(0, 200)) });
      })
      .catch((err) => {
        logErr(`cannot read SIM cards of ${serial}: ${err.message}`);
        resolve({ sims: [], error: t('讀不到 SIM 卡資訊：{0}', err.message) });
      });
  });
}

// SIM cards are read once per phone and kept until the phone disconnects or the viewer asks
// for a fresh read (refresh button, SIM sheet).
function getSims(phoneId, serial) {
  if (!simCache.has(phoneId)) {
    const read = readSimsOnPhone(serial);
    simCache.set(phoneId, read);
    read.then((result) => {
      if (simCache.get(phoneId) === read) simResults.set(phoneId, result);
    });
  }
  return simCache.get(phoneId);
}

function forgetSims(phoneId) {
  simCache.delete(phoneId);
  simResults.delete(phoneId);
}

function applySims(d, read) {
  d.sims = withSimNumbers(d.id, read);
  if (read.error) d.simError = read.error;
}

// A typed number wins over the one read from the SIM: the user typed it on purpose.
function withSimNumbers(phoneId, read) {
  const typed = loadSimNumbers();
  return read.sims.map((sim) => {
    const manual = typed[simNumberKey(phoneId, sim)] || '';
    return {
      slot: sim.slot,
      carrier: sim.carrier || '',
      number: manual || sim.number || '',
      numberSource: manual ? 'manual' : sim.number ? 'sim' : '',
      simNumber: sim.number || '',
      iccid: sim.iccid || ''
    };
  });
}

async function attachSims(devices) {
  const ready = devices.filter((d) => d.state === 'device');
  const present = new Set(ready.map((d) => d.id));
  for (const id of [...simCache.keys()]) {
    if (!present.has(id)) forgetSims(id);
  }
  await Promise.all(ready.map(async (d) => applySims(d, await getSims(d.id, d.serial))));
  return devices;
}

// Starting a stream must not wait for a first SIM read: phones already read get their SIM
// cards now, the others are read in the background and the viewers updated afterwards.
function attachCachedSims(devices) {
  let missing = false;
  for (const d of devices) {
    if (d.state !== 'device') continue;
    const read = simResults.get(d.id);
    if (read) applySims(d, read);
    else {
      missing = true;
      getSims(d.id, d.serial);
    }
  }
  if (missing) Promise.all([...simCache.values()]).then(() => refreshDevicesAndBroadcast());
  return devices;
}

// An empty number removes the typed number, so the number read from the SIM shows again.
async function setSimNumber(serial, slot, number) {
  const clean = String(number || '').replace(/[^\d+\-\s()]/g, '').replace(/\s+/g, ' ').trim().slice(0, SIM_NUMBER_MAX_LENGTH);
  const devices = await listDevices();
  const phone = devices.find((d) => d.connections && d.connections.some((c) => c.serial === serial));
  if (!phone || !phone.sims) throw new Error(t('找不到這支手機'));
  const sim = phone.sims.find((s) => s.slot === Number(slot));
  if (!sim) throw new Error(t('這支手機沒有卡 {0}', slot));
  const numbers = { ...loadSimNumbers() };
  const key = simNumberKey(phone.id, sim);
  if (clean) numbers[key] = clean;
  else delete numbers[key];
  await fs.promises.mkdir(path.dirname(SIM_NUMBERS_FILE), { recursive: true });
  const tmp = `${SIM_NUMBERS_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(numbers, null, 2) + '\n');
  await fs.promises.rename(tmp, SIM_NUMBERS_FILE);
  simNumbers = numbers;
}

const { createWireless } = require('./wireless.cjs');
const { StreamRecorder } = require('./recorder.cjs');
const { createTransfer } = require('./transfer.cjs');
const wireless = createWireless({
  execAdb,
  logErr: (msg) => logErr(msg),
  dataDir: path.dirname(DEVICE_NAMES_FILE),
  emit: (msg) => {
    broadcastJson(msg);
    if (msg.state === 'done') refreshDevicesAndBroadcast();
  },
  onAdbRestart: () => broadcastJson({ type: 'error', message: t('已重新啟動 adb 以恢復 Wi-Fi 連線，即時畫面會重新連線') })
});

// The device name from the phone's settings (e.g. "Xiaomi 14"), else its marketing name,
// plus the hardware serial that identifies the phone on any connection.
async function getPhoneInfo(serial) {
  if (phoneInfoCache.has(serial)) return phoneInfoCache.get(serial);
  try {
    const { stdout } = await execAdb(
      ['-s', serial, 'shell', 'getprop ro.serialno; settings get global device_name; getprop ro.product.marketname'],
      5000
    );
    const lines = stdout.split(/\r?\n/).map((line) => line.trim());
    const info = {
      hwSerial: lines[0] || '',
      name: lines.slice(1).find((line) => line && line !== 'null') || ''
    };
    phoneInfoCache.set(serial, info);
    return info;
  } catch (err) {
    logErr(`cannot read device name of ${serial}: ${err.message}`);
    return { hwSerial: '', name: '' };
  }
}

// Every adb connection, including a phone's extra Wi-Fi connections.
async function listAllDevices() {
  const { stdout } = await execAdb(['devices', '-l'], 6000);
  const lines = stdout.split(/\r?\n/).slice(1);
  const devices = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const kv = {};
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(':');
      if (idx > 0) kv[token.slice(0, idx)] = token.slice(idx + 1);
    }
    const dev = {
      serial,
      state,
      // Network devices are "ip:port" or an mDNS name; USB devices report their usb port.
      transport: kv.usb ? 'usb'
        : /:\d+$|\._adb-tls-connect\._tcp$/.test(serial) ? 'wifi'
        : /^emulator-\d+$/.test(serial) ? 'emulator' : 'usb',
      model: kv.model || kv.device || serial,
      product: kv.product || '',
      device: kv.device || ''
    };
    if (state === 'device') {
      dev.screen = await getScreenSize(serial);
      const info = await getPhoneInfo(serial);
      dev.name = info.name;
      dev.hwSerial = info.hwSerial;
    }
    dev.alias = loadDeviceAliases()[aliasKey(serial)] || '';
    dev.label = dev.alias || dev.name || dev.model;
    devices.push(dev);
  }
  return devices;
}

// One phone can have several adb connections at once: USB, adb tcpip ("ip:5555") and wireless
// debugging. Each phone is listed once, identified by its hardware serial, and its serial is the
// connection to use: USB while plugged in, else the Wi-Fi connection a stream already uses,
// else wireless debugging (adb reconnects it after a reboot), else the first one.
const phoneIdBySerial = new Map(); // adb serial -> phone id, set when the device list is built

function phoneIdOf(serial) {
  if (phoneIdBySerial.has(serial)) return phoneIdBySerial.get(serial);
  const info = phoneInfoCache.get(serial);
  return (info && info.hwSerial) || serial;
}

function samePhone(a, b) {
  return Boolean(a) && Boolean(b) && phoneIdOf(a) === phoneIdOf(b);
}

function connectionRank(d) {
  if (d.transport !== 'wifi') return 3;
  if (d.serial === engine.serial || d.serial === bg.serial) return 2;
  return /\._adb-tls-connect\._tcp$/.test(d.serial) ? 1 : 0;
}

function collapsePhones(devices) {
  const out = [];
  const listed = new Map(); // phone id -> index in out
  // A phone has at most one USB (or emulator) connection, so two of them are two devices even
  // when they report the same hardware serial (emulator copies of one image do).
  const localIds = new Set();
  for (const d of devices) {
    const conn = { serial: d.serial, transport: d.transport, state: d.state };
    let id = d.state === 'device' && d.hwSerial ? d.hwSerial : d.serial;
    if (d.transport !== 'wifi') {
      if (localIds.has(id)) id = d.serial;
      localIds.add(id);
    }
    phoneIdBySerial.set(d.serial, id);
    if (d.state !== 'device' || !d.hwSerial) {
      out.push({ ...d, id, connections: [conn] });
      continue;
    }
    const i = listed.get(id);
    if (i === undefined) {
      listed.set(id, out.length);
      out.push({ ...d, id, connections: [conn] });
      continue;
    }
    const connections = [...out[i].connections, conn];
    const best = connectionRank(d) > connectionRank(out[i]) ? d : out[i];
    out[i] = { ...best, id, connections };
  }
  for (const d of out) {
    const usb = d.connections.find((c) => c.transport === 'usb');
    d.usbSerial = usb ? usb.serial : '';
    if (!usb) {
      const local = d.connections.find((c) => c.transport === 'emulator');
      if (local) d.transport = 'emulator';
    }
    d.wifiSerials = d.connections.filter((c) => c.transport === 'wifi').map((c) => c.serial);
  }
  return out;
}

async function listDevices() {
  return attachSims(collapsePhones(await listAllDevices()));
}

async function resolveSerial(requested) {
  const all = await listAllDevices();
  const devices = attachCachedSims(collapsePhones(all));
  const ready = devices.filter((d) => d.state === 'device');
  if (ready.length === 0) {
    throw new Error(t('找不到已授權連線的 Android 裝置：請用 USB 接上並開啟 USB 除錯，或在側邊欄用「無線連線」配對。'));
  }
  if (requested) {
    // Any connection can be asked for by serial. A connection that is gone (USB unplugged)
    // still names its phone, which is then reached over its current connection.
    const found = all.find((d) => d.serial === requested && d.state === 'device')
      || ready.find((d) => d.id === phoneIdOf(requested) || d.id === requested);
    if (!found) {
      throw new Error(t('找不到序號為 {0} 的連線裝置，可用裝置：{1}', requested, ready.map((d) => d.serial).join(', ')));
    }
    return { device: found, devices };
  }
  return { device: ready[0], devices };
}

async function getCurrentApp(serial) {
  try {
    const { stdout } = await execAdb(
      ['-s', serial, 'shell', 'dumpsys window displays | grep -E "mCurrentFocus|mFocusedApp" | head -n 4'],
      4000
    );
    const m = stdout.match(/([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\/([a-zA-Z0-9_.$]+)/);
    if (m) return { package: m[1], activity: m[2] };
  } catch {}
  return { package: '', activity: '' };
}

// sfDisplayId (optional) selects a SurfaceFlinger display, e.g. the background virtual display.
function captureSnapshotJpeg(serial, maxWidth = 420, sfDisplayId = null) {
  return process.platform === 'darwin'
    ? captureSnapshotWithSips(serial, maxWidth, sfDisplayId)
    : captureSnapshotWithFfmpeg(serial, maxWidth, 8, sfDisplayId);
}

function screencapArgs(serial, sfDisplayId) {
  return ['-s', serial, 'exec-out', 'screencap', ...(sfDisplayId ? ['-d', String(sfDisplayId)] : []), '-p'];
}

// macOS ships sips, so screenshots need no extra install there (and sips is faster
// than ffmpeg for a single PNG -> JPEG conversion).
const PNG_SIGNATURE = 0x89504e47;

// Full-resolution PNG straight from the phone.
async function captureScreenPng(serial, sfDisplayId = null) {
  const { stdout: png } = await execFileAsync(
    ADB_BIN,
    screencapArgs(serial, sfDisplayId),
    { encoding: 'buffer', timeout: 8000, maxBuffer: 64 * 1024 * 1024 }
  );
  if (png.length < 8 || png.readUInt32BE(0) !== PNG_SIGNATURE) {
    throw new Error(t('手機回傳的截圖不是有效的 PNG'));
  }
  return png;
}

// screencap addresses virtual displays by their SurfaceFlinger id, which is only listed
// next to the display name; the background session gives its display a unique name.
async function findSurfaceFlingerDisplayId(serial, name) {
  const { stdout } = await execAdb(['-s', serial, 'shell', 'dumpsys SurfaceFlinger --display-id'], 5000);
  for (const line of stdout.split('\n')) {
    const m = line.match(/^Display (\d+) .*displayName="([^"]*)"/);
    if (m && m[2] === name) return m[1];
  }
  throw new Error(t('找不到背景畫面的截圖來源（這支手機可能不支援擷取虛擬畫面）'));
}

async function captureSessionPng(s) {
  if (s === bg) {
    if (!bg.running) throw new Error(t('背景畫面沒有開啟'));
    return captureScreenPng(bg.serial, await findSurfaceFlingerDisplayId(bg.serial, bg.vdName));
  }
  return captureScreenPng(s.serial);
}

// Top activity on one display, from the activity manager's per-display task list.
async function getTopAppOnDisplay(serial, displayId) {
  try {
    const { stdout } = await execAdb(['-s', serial, 'shell', 'dumpsys activity activities'], 6000);
    const start = stdout.search(new RegExp(`^Display #${displayId}\\b`, 'm'));
    if (start < 0) return { package: '', activity: '' };
    const rest = stdout.slice(start + 1);
    const next = rest.search(/^Display #\d+/m);
    const section = next < 0 ? rest : rest.slice(0, next);
    const m = section.match(/ActivityRecord\{[^}]*? u\d+ ([a-zA-Z0-9_.]+)\/([a-zA-Z0-9_.$]+)/);
    if (m) return { package: m[1], activity: m[2].startsWith('.') ? m[1] + m[2] : m[2] };
  } catch (err) {
    logErr(`reading top app on display ${displayId} failed: ${err.message}`);
  }
  return { package: '', activity: '' };
}

async function captureSnapshotWithSips(serial, maxWidth, sfDisplayId) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'android-live-snap-'));
  const pngPath = path.join(dir, 'screen.png');
  const jpgPath = path.join(dir, 'screen.jpg');
  try {
    const png = await captureScreenPng(serial, sfDisplayId);
    await fs.promises.writeFile(pngPath, png);
    await execFileAsync(
      '/usr/bin/sips',
      ['-s', 'format', 'jpeg', '-s', 'formatOptions', '60', '--resampleWidth', String(maxWidth), pngPath, '--out', jpgPath],
      { timeout: 8000 }
    );
    return await fs.promises.readFile(jpgPath);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

function captureSnapshotWithFfmpeg(serial, maxWidth, quality = 8, sfDisplayId = null) {
  return new Promise((resolve, reject) => {
    const adbProc = spawn(ADB_BIN, screencapArgs(serial, sfDisplayId), {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const ffProc = spawn(
      FFMPEG_BIN,
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-f', 'png_pipe',
        '-i', 'pipe:0',
        '-vf', `scale=${maxWidth}:-2`,
        '-map_metadata', '-1',
        '-q:v', String(quality),
        '-f', 'mjpeg',
        'pipe:1'
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    const chunks = [];
    let errText = '';
    const timer = setTimeout(() => {
      try { adbProc.kill('SIGKILL'); } catch {}
      try { ffProc.kill('SIGKILL'); } catch {}
      reject(new Error('screencap timeout'));
    }, 8000);

    adbProc.stdout.pipe(ffProc.stdin);
    adbProc.stderr.on('data', (d) => { errText += d.toString(); });
    ffProc.stderr.on('data', (d) => { errText += d.toString(); });
    ffProc.stdout.on('data', (d) => chunks.push(d));
    adbProc.on('error', (e) => { clearTimeout(timer); reject(e); });
    ffProc.on('error', (e) => { clearTimeout(timer); reject(e); });
    ffProc.on('close', (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (buf.length > 0) resolve(buf);
      else reject(new Error(errText.trim() || `ffmpeg exited ${code}`));
    });
  });
}

// ============================================================================
// Zero-dependency RFC 6455 WebSocket Server (Binary + Text)
// ============================================================================
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

class WsClient {
  constructor(socket) {
    this.socket = socket;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.onMessage = null;
    this.onClose = null;
    this.hasConfig = false;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup());
    socket.on('error', () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.destroy(); } catch {}
    if (this.onClose) this.onClose(this);
  }

  _onData(chunk) {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + payloadLen) return;

      let payload = Buffer.from(this.buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i & 3];
        }
      }
      this.buf = this.buf.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x9) {
        this._writeRaw(encodeWsFrame(0x0a, payload));
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (this.onMessage) this.onMessage(opcode === 0x1 ? 'text' : 'binary', payload);
      }
    }
  }

  _writeRaw(frameBuf) {
    if (this.closed || this.socket.destroyed) return false;
    // Drop non-essential frames if socket backpressured > 2MB
    if (this.socket.writableLength > 2 * 1024 * 1024) return false;
    try {
      this.socket.write(frameBuf);
      return true;
    } catch {
      this._cleanup();
      return false;
    }
  }

  sendBinary(buf) {
    return this._writeRaw(encodeWsFrame(0x2, buf));
  }

  sendJson(obj) {
    return this._writeRaw(encodeWsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
  }

  close() {
    if (this.closed) return;
    try { this.socket.end(encodeWsFrame(0x8, Buffer.alloc(0))); } catch {}
    this._cleanup();
  }
}

// ============================================================================
// Scrcpy 5.1 Direct Engine (60fps H.264 + <3ms Binary Control Socket)
// ============================================================================
const KEYCODE_MAP = {
  HOME: 3,
  BACK: 4,
  POWER: 26,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  ENTER: 66,
  DEL: 67,
  APP_SWITCH: 187,
  SLEEP: 223,
  WAKEUP: 224
};

function buildTouchMsg(action, pointerId, x, y, screenW, screenH) {
  const buf = Buffer.allocUnsafe(32);
  buf.writeUInt8(2, 0); // TYPE_INJECT_TOUCH_EVENT
  buf.writeUInt8(action, 1); // 0=DOWN, 1=UP, 2=MOVE
  buf.writeBigInt64BE(BigInt(pointerId), 2);
  buf.writeInt32BE(Math.max(0, Math.min(screenW - 1, Math.round(x))), 10);
  buf.writeInt32BE(Math.max(0, Math.min(screenH - 1, Math.round(y))), 14);
  buf.writeUInt16BE(screenW, 18);
  buf.writeUInt16BE(screenH, 20);
  buf.writeUInt16BE(action === 1 ? 0 : 0xffff, 22); // pressure
  buf.writeUInt32BE(1, 24); // actionButton = AMOTION_EVENT_BUTTON_PRIMARY
  buf.writeUInt32BE(action === 1 ? 0 : 1, 28); // buttons
  return buf;
}

function buildScrollMsg(x, y, screenW, screenH, hScroll, vScroll) {
  const buf = Buffer.allocUnsafe(21);
  buf.writeUInt8(3, 0); // TYPE_INJECT_SCROLL_EVENT
  buf.writeInt32BE(Math.max(0, Math.min(screenW - 1, Math.round(x))), 1);
  buf.writeInt32BE(Math.max(0, Math.min(screenH - 1, Math.round(y))), 5);
  buf.writeUInt16BE(screenW, 9);
  buf.writeUInt16BE(screenH, 11);
  const clampI16 = (v) => Math.max(-32768, Math.min(32767, Math.round((Math.max(-16, Math.min(16, v)) / 16) * 32767)));
  buf.writeInt16BE(clampI16(hScroll), 13);
  buf.writeInt16BE(clampI16(vScroll), 15);
  buf.writeUInt32BE(0, 17);
  return buf;
}

function buildKeycodeMsg(action, keycode, metaState = 0) {
  const buf = Buffer.allocUnsafe(14);
  buf.writeUInt8(0, 0); // TYPE_INJECT_KEYCODE
  buf.writeUInt8(action, 1); // 0=DOWN, 1=UP
  buf.writeInt32BE(keycode, 2);
  buf.writeInt32BE(0, 6); // repeat
  buf.writeInt32BE(metaState, 10);
  return buf;
}

let clipSeq = 1n;
function buildSetClipboardMsg(textBuf, paste) {
  const buf = Buffer.allocUnsafe(14 + textBuf.length);
  buf.writeUInt8(9, 0); // TYPE_SET_CLIPBOARD
  buf.writeBigUInt64BE(clipSeq++, 1);
  buf.writeUInt8(paste ? 1 : 0, 9);
  buf.writeUInt32BE(textBuf.length, 10);
  textBuf.copy(buf, 14);
  return buf;
}

// copyKey: 0 = none, 1 = inject COPY, 2 = inject CUT. With clipboard autosync on (the
// server default), the resulting clipboard change comes back as a device message.
function buildGetClipboardMsg(copyKey) {
  return Buffer.from([8, copyKey]); // TYPE_GET_CLIPBOARD
}

function buildSimpleControlMsg(type) {
  return Buffer.from([type]);
}

function encodeVideoMetaFrame(videoW, videoH, physW, physH) {
  const buf = Buffer.allocUnsafe(17);
  buf[0] = 0x01;
  buf.writeUInt32BE(videoW, 1);
  buf.writeUInt32BE(videoH, 5);
  buf.writeUInt32BE(physW, 9);
  buf.writeUInt32BE(physH, 13);
  return buf;
}

function encodeH264Frame(isConfig, isKey, ptsBigInt, payload) {
  const buf = Buffer.allocUnsafe(10 + payload.length);
  buf[0] = 0x02;
  buf[1] = (isConfig ? 1 : 0) | (isKey ? 2 : 0);
  buf.writeBigUInt64BE(ptsBigInt & 0x1fffffffffffffffn, 2);
  payload.copy(buf, 10);
  return buf;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = addr.port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function connectTcp(port, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('TCP connect timeout'));
    }, timeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.setNoDelay(true);
      resolve(sock);
    });
    sock.once('error', (err) => {
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    });
  });
}

// A stream session is one scrcpy-server process with its video and control sockets.
// 'main' mirrors the phone's own screen. 'background' runs on a new virtual display, so the
// agent can work in apps there while the phone screen stays with the user.
function createSessionState(kind) {
  return {
    kind,
    serial: null,
    model: '',
    // physScreen is the size of the display being captured (the phone screen, or the virtual
    // display); videoSize comes from scrcpy's session packet (null until the stream reports it).
    physScreen: null,
    videoSize: null,
    running: false,
    starting: null,
    scid: null,
    adbPort: null,
    srvProc: null,
    videoSock: null,
    ctrlSock: null,
    configFrame: null,
    lastKeyFrame: null,
    // Recent scrcpy-server output lines, numbered so callers can read only newer ones.
    serverLines: [],
    serverLineSeq: 0,
    // Background session only: the virtual display's logical id and SurfaceFlinger name.
    displayId: null,
    vdName: null
  };
}

const engine = {
  ...createSessionState('main'),
  devices: [],
  // Set while this worker has turned the phone's screen off (scrcpy turns it back on when the
  // main stream ends).
  screenOff: false,
  clients: new Set(),
  httpServer: null,
  httpPort: null,
  httpToken: crypto.randomBytes(24).toString('hex'),
  // Which display a newly opened sidebar shows: the background display after the agent opens
  // one, until the user switches back or it closes.
  defaultView: 'main',
  // Set when the agent asks for the wireless pairing panel before any sidebar is connected.
  openWifiOnConnect: false,
  // Phone whose stream ended because its connection went away (e.g. USB unplugged); the stream
  // resumes on another connection of that phone while a sidebar is watching.
  resumePhone: null,
  // Multi-phone view: input on one phone is repeated on every other phone shown.
  syncInput: false,
  lastActivityAt: Date.now()
};

const bg = createSessionState('background');

// Phone-screen streams of the other phones shown side by side in the multi-phone view, keyed by
// phone id. The phone the main stream shows is never duplicated here: its tile uses `engine`.
const tiles = new Map();
const TILE_IDLE_MS = 8000;

function tileFor(phoneId) {
  let s = tiles.get(phoneId);
  if (!s) {
    s = createSessionState(`tile:${phoneId}`);
    s.phoneId = phoneId;
    tiles.set(phoneId, s);
  }
  return s;
}

function isTile(s) {
  return s !== engine && s !== bg;
}

// The running phone-screen stream of a phone, if any (main stream or a multi-phone tile).
function phoneSession(serial) {
  if (!serial) return null;
  if (engine.running && samePhone(engine.serial, serial)) return engine;
  for (const tile of tiles.values()) {
    if (tile.running && samePhone(tile.serial, serial)) return tile;
  }
  return null;
}

function watched(s) {
  for (const c of engine.clients) {
    if (c.view === s.kind) return true;
  }
  return false;
}

// Tiles nobody shows any more are stopped after a short delay, so a reload does not restart them.
function releaseUnwatchedTiles() {
  setTimeout(() => {
    for (const [id, tile] of tiles) {
      if (watched(tile)) continue;
      stopSession(tile, 'unwatched');
      tiles.delete(id);
    }
  }, TILE_IDLE_MS);
}

function sessionFor(view) {
  if (view === 'background' && bg.running) return bg;
  if (typeof view === 'string' && view.startsWith('tile:')) return tiles.get(view.slice(5)) || engine;
  return engine;
}

function backgroundInfo() {
  if (!bg.running) return null;
  return { serial: bg.serial, displayId: bg.displayId, screen: bg.physScreen, video: bg.videoSize };
}

function statusMessage(view = 'main') {
  const s = sessionFor(view);
  return {
    type: 'status',
    view: view === 'none' ? 'none' : s.kind,
    streaming: s.running,
    serial: isTile(s) ? s.serial : engine.serial,
    model: isTile(s) ? s.model : engine.model,
    syncInput: engine.syncInput,
    screen: s.physScreen,
    video: s.videoSize,
    devices: engine.devices,
    background: backgroundInfo(),
    screenOff: engine.screenOff
  };
}

function broadcastStatus() {
  for (const c of engine.clients) {
    c.sendJson(statusMessage(c.view));
  }
}

// Video frames and agent overlays go only to viewers showing that session.
function broadcastVideo(s, buf) {
  for (const c of engine.clients) {
    if (c.view === s.kind) c.sendBinary(buf);
  }
}

function broadcastToView(s, obj) {
  for (const c of engine.clients) {
    if (c.view === s.kind) c.sendJson(obj);
  }
}

function broadcastJson(obj) {
  for (const c of engine.clients) {
    c.sendJson(obj);
  }
}

function sendControlTo(s, buf) {
  if (!s.ctrlSock || s.ctrlSock.destroyed) return false;
  try {
    s.ctrlSock.write(buf);
    return true;
  } catch {
    return false;
  }
}

function sendControl(buf) {
  return sendControlTo(engine, buf);
}

// Any running session can carry messages that are not tied to a display (clipboard,
// screen power); prefer the main one.
function anyRunningSession() {
  if (engine.running) return engine;
  if (bg.running) return bg;
  return null;
}

// ============================================================================
// Two-way clipboard sync (computer <-> phone)
//
// Phone -> computer: scrcpy-server runs with clipboard autosync (its default), so every
// clipboard change on the phone arrives as a device message on the control socket.
// Computer -> phone: Cmd+V in the viewer pastes the computer clipboard on the phone. Automatic
// push is opt-in (viewer switch, off whenever the worker starts) because it would put
// everything copied on the computer, including Universal Clipboard items from other devices,
// onto the phone. When on, a small osascript watcher reports pasteboard changes and the text
// is pushed with SET_CLIPBOARD (paste = false); when off, the pasteboard is not read at all.
// Each side remembers the text it just wrote to the other side for a short window so a
// change is never bounced back.
//
// Typing (input_text / viewer keys) pastes through the phone clipboard. Afterwards the
// last synced clipboard text is restored, so typing does not replace what the user copied.
// ============================================================================
const CLIPBOARD_MAX_BYTES = (1 << 18) - 14; // scrcpy SET_CLIPBOARD text limit
const ECHO_WINDOW_MS = 1500;
const REPEAT_WINDOW_MS = 1000;
const KEYCODE_PASTE = 279;
const RESTORE_DELAY_MS = 600;
const HOST_CLIPBOARD_SUPPORTED = process.platform === 'darwin';
const UTF8_ENV = { ...process.env, LANG: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8' };

const clipboard = {
  pushToDevice: false, // viewer switch: automatically push computer clipboard changes to the phone
  watcher: null,
  // Last text known to be on the phone clipboard as the user's own content (null = unknown).
  deviceText: null,
  restoreTimer: null,
  deviceEcho: null, // { text, until }: text we just set on the phone
  deviceRepeat: null, // { text, until }: phone text just synced (the phone may report one copy several times)
  hostEcho: null    // { text, until }: text we just set on the computer
};

function isEcho(echo, text) {
  return Boolean(echo) && echo.text === text && Date.now() < echo.until;
}

// paste = true also injects PASTE on the display that session controls.
function setDeviceClipboard(text, paste, session = anyRunningSession()) {
  if (!session) return false;
  const textBuf = Buffer.from(text, 'utf8');
  if (textBuf.length > CLIPBOARD_MAX_BYTES) {
    logErr(`clipboard text too large for the phone (${textBuf.length} bytes), skipped`);
    return false;
  }
  clipboard.deviceEcho = { text, until: Date.now() + ECHO_WINDOW_MS };
  return sendControlTo(session, buildSetClipboardMsg(textBuf, paste));
}

function cancelClipboardRestore() {
  if (clipboard.restoreTimer) {
    clearTimeout(clipboard.restoreTimer);
    clipboard.restoreTimer = null;
  }
}

// Types text on the phone by pasting it, then puts the user's clipboard back.
function typeTextOnDevice(text, session = engine) {
  if (!setDeviceClipboard(text, true, session)) return false;
  cancelClipboardRestore();
  clipboard.restoreTimer = setTimeout(() => {
    clipboard.restoreTimer = null;
    if (clipboard.deviceText !== null) setDeviceClipboard(clipboard.deviceText, false);
  }, RESTORE_DELAY_MS);
  return true;
}

function writeHostClipboard(text) {
  if (!HOST_CLIPBOARD_SUPPORTED) return;
  clipboard.hostEcho = { text, until: Date.now() + ECHO_WINDOW_MS };
  const proc = spawn('/usr/bin/pbcopy', [], { env: UTF8_ENV, stdio: ['pipe', 'ignore', 'pipe'] });
  let errText = '';
  proc.stderr.on('data', (d) => { errText += d.toString(); });
  proc.on('error', (err) => logErr(`pbcopy failed: ${err.message}`));
  proc.on('close', (code) => {
    if (code !== 0) logErr(`pbcopy exited ${code}: ${errText.trim()}`);
  });
  proc.stdin.end(text, 'utf8');
}

function readHostClipboard() {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/pbpaste', [], { env: UTF8_ENV, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 3000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

function onDeviceClipboard(text) {
  // A cleared phone clipboard should not wipe the computer clipboard.
  if (!text || isEcho(clipboard.deviceEcho, text) || isEcho(clipboard.deviceRepeat, text)) return;
  clipboard.deviceRepeat = { text, until: Date.now() + REPEAT_WINDOW_MS };
  cancelClipboardRestore(); // the user copied something new on the phone; keep it
  clipboard.deviceText = text;
  writeHostClipboard(text);
  broadcastJson({ type: 'clipboard', direction: 'to-host', length: text.length });
}

function onHostClipboard(text) {
  if (!clipboard.pushToDevice || !anyRunningSession() || isEcho(clipboard.hostEcho, text)) return;
  if (setDeviceClipboard(text, false)) {
    clipboard.deviceText = text;
    broadcastJson({ type: 'clipboard', direction: 'to-device', length: text.length });
  }
}

// Pastes the computer clipboard into the focused field on that session's display (viewer Cmd+V).
async function pasteHostClipboard(session = engine) {
  if (!HOST_CLIPBOARD_SUPPORTED) {
    sendControlTo(session, buildKeycodeMsg(0, KEYCODE_PASTE));
    sendControlTo(session, buildKeycodeMsg(1, KEYCODE_PASTE));
    return;
  }
  const text = await readHostClipboard();
  if (!text) return;
  if (setDeviceClipboard(text, true, session)) clipboard.deviceText = text;
}

function startHostClipboardWatcher() {
  if (!HOST_CLIPBOARD_SUPPORTED || clipboard.watcher) return;
  const script = path.join(__dirname, 'mac-clipboard-watch.js');
  const proc = spawn('/usr/bin/osascript', ['-l', 'JavaScript', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  clipboard.watcher = proc;
  const lines = readline.createInterface({ input: proc.stdout });
  lines.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      logErr(`clipboard watcher sent invalid line: ${line.slice(0, 120)}`);
      return;
    }
    if (typeof msg.text === 'string' && msg.text) onHostClipboard(msg.text);
  });
  proc.stderr.on('data', (d) => logErr(`clipboard watcher: ${d.toString().trim()}`));
  proc.on('error', (err) => logErr(`clipboard watcher failed to start: ${err.message}`));
  proc.on('exit', (code, signal) => {
    if (clipboard.watcher === proc) clipboard.watcher = null;
    if (code !== 0 && signal !== 'SIGTERM') logErr(`clipboard watcher exited (code=${code}, signal=${signal})`);
  });
}

function stopHostClipboardWatcher() {
  if (clipboard.watcher) {
    try { clipboard.watcher.kill('SIGTERM'); } catch {}
    clipboard.watcher = null;
  }
}

function setClipboardPush(enabled) {
  clipboard.pushToDevice = HOST_CLIPBOARD_SUPPORTED && enabled;
  if (clipboard.pushToDevice && engine.running) startHostClipboardWatcher();
  if (!clipboard.pushToDevice) stopHostClipboardWatcher();
  broadcastJson(clipboardPushState());
}

function clipboardPushState() {
  return { type: 'clipboard-push', enabled: clipboard.pushToDevice, supported: HOST_CLIPBOARD_SUPPORTED };
}

// Stream-scoped cleanup; the pushToDevice switch is kept for the next stream.
function stopClipboardSync() {
  cancelClipboardRestore();
  stopHostClipboardWatcher();
  clipboard.deviceText = null;
  clipboard.deviceEcho = null;
  clipboard.deviceRepeat = null;
  clipboard.hostEcho = null;
}

// Parses scrcpy device messages: 0 CLIPBOARD [len u32][utf8], 1 ACK_CLIPBOARD [seq u64],
// 2 UHID_OUTPUT [id u16][size u16][data]. Returns a function to feed socket chunks into.
function createDeviceMessageParser(onClipboardText) {
  let buf = Buffer.alloc(0);
  let broken = false;
  return (chunk) => {
    if (broken) return;
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    while (buf.length >= 1) {
      const type = buf[0];
      let size;
      if (type === 0) {
        if (buf.length < 5) return;
        size = 5 + buf.readUInt32BE(1);
      } else if (type === 1) {
        size = 9;
      } else if (type === 2) {
        if (buf.length < 5) return;
        size = 5 + buf.readUInt16BE(3);
      } else {
        broken = true;
        logErr(`unknown scrcpy device message type ${type}; clipboard sync stopped for this stream`);
        return;
      }
      if (buf.length < size) return;
      if (type === 0) onClipboardText(buf.subarray(5, size).toString('utf8'));
      buf = buf.subarray(size);
    }
  };
}

// ============================================================================
// User screenshots from the viewer (full resolution, macOS only)
// ============================================================================
function screenshotFileName(date) {
  const p = (n) => String(n).padStart(2, '0');
  return t('Android 截圖') + ` ${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
    + `${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}.png`;
}

async function writeUniqueFile(dir, name, data) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 100; i += 1) {
    const file = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try {
      await fs.promises.writeFile(file, data, { flag: 'wx' });
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new Error(t('桌面上同名截圖太多，無法儲存'));
}

async function copyPngToHostClipboard(png) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'android-live-shot-'));
  try {
    const file = path.join(dir, 'screenshot.png');
    await fs.promises.writeFile(file, png);
    await execFileAsync('/usr/bin/osascript', [
      '-e', 'on run argv',
      '-e', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)',
      '-e', 'end run',
      file
    ], { timeout: 10000 });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// target: 'desktop' saves a PNG to ~/Desktop, 'clipboard' puts the image on the clipboard.
async function takeUserScreenshot(target, session = engine) {
  if (!HOST_CLIPBOARD_SUPPORTED) throw new Error(t('截圖儲存目前只支援 macOS'));
  if (!session.serial) throw new Error(t('尚未連線手機'));
  const png = await captureSessionPng(session);
  if (target === 'clipboard') {
    await copyPngToHostClipboard(png);
    return { target };
  }
  const file = await writeUniqueFile(path.join(os.homedir(), 'Desktop'), screenshotFileName(new Date()), png);
  return { target, name: path.basename(file), path: file };
}

// ============================================================================
// Stream sessions (scrcpy-server lifecycle)
// ============================================================================
const RESET_VIDEO = 17;
const ROTATE_DEVICE = 11;

function sessionInfo(s) {
  return {
    serial: s.serial,
    model: s.model,
    screen: s.physScreen,
    video: s.videoSize,
    devices: engine.devices,
    ...(s === bg ? { displayId: s.displayId } : {})
  };
}

// Sends a viewer what it needs to start decoding this session right away.
function sendSessionInit(client, s) {
  if (!s.running || !s.videoSize) return;
  client.sendBinary(encodeVideoMetaFrame(s.videoSize.width, s.videoSize.height, s.physScreen.width, s.physScreen.height));
  if (s.configFrame) client.sendBinary(s.configFrame);
  if (s.lastKeyFrame) client.sendBinary(s.lastKeyFrame);
  // A fresh keyframe so the picture is clean without waiting for the next periodic one.
  sendControlTo(s, buildSimpleControlMsg(RESET_VIDEO));
}

function setClientView(client, view) {
  if (view === 'none') {
    // The multi-phone view's own page shows no stream; its tiles do.
    client.view = 'none';
    client.sendJson(statusMessage('none'));
    releaseUnwatchedTiles();
    return;
  }
  const s = sessionFor(view);
  client.view = s.kind;
  client.sendJson(statusMessage(client.view));
  if (s.running) {
    sendSessionInit(client, s);
  } else if (s === engine && !engine.starting && engine.serial) {
    startScrcpy(engine.serial).catch((err) => client.sendJson({ type: 'error', message: err.message }));
  }
  releaseUnwatchedTiles();
}

// A multi-phone tile shows the main stream when it is that phone, else its own stream.
function attachTileClient(client, serial) {
  if (engine.serial && samePhone(engine.serial, serial)) {
    setClientView(client, 'main');
    return;
  }
  const s = tileFor(phoneIdOf(serial));
  client.view = s.kind;
  client.sendJson(statusMessage(client.view));
  if (s.running) {
    sendSessionInit(client, s);
  } else if (!s.starting) {
    startSession(s, s.serial || serial).catch((err) => client.sendJson({ type: 'error', message: err.message }));
  }
}

// Sessions in the multi-phone view, which synchronized input is repeated on.
function gridSessions() {
  const list = [];
  if (engine.running) list.push(engine);
  for (const tile of tiles.values()) {
    if (tile.running && watched(tile)) list.push(tile);
  }
  return list;
}

function setSyncInput(enabled) {
  engine.syncInput = Boolean(enabled);
  broadcastJson({ type: 'sync-input', enabled: engine.syncInput });
}

// Repeats a viewer's input on the other phones of the multi-phone view. Positions are scaled
// to each phone's video size, so a tap lands on the same relative spot.
function mirrorInput(from, apply) {
  if (!engine.syncInput || from === bg) return;
  for (const phone of gridSessions()) {
    if (phone === from || !phone.videoSize) continue;
    try {
      apply(phone);
    } catch (err) {
      logErr(`sync input failed on ${phone.serial}: ${err.message}`);
    }
  }
}

function stopSession(s, reason = 'stopped') {
  if (s === engine) stopClipboardSync();
  stopRecordingFor(s, 'stream-ended');
  s.running = false;
  if (s.videoSock) {
    try { s.videoSock.destroy(); } catch {}
    s.videoSock = null;
  }
  if (s.ctrlSock) {
    try { s.ctrlSock.destroy(); } catch {}
    s.ctrlSock = null;
  }
  if (s.srvProc) {
    try { s.srvProc.kill('SIGKILL'); } catch {}
    s.srvProc = null;
  }
  if (s.adbPort && s.serial) {
    const portToRemove = s.adbPort;
    const serialToRemove = s.serial;
    s.adbPort = null;
    execAdb(['-s', serialToRemove, 'forward', '--remove', `tcp:${portToRemove}`], 3000).catch(() => {});
  }
  s.configFrame = null;
  s.lastKeyFrame = null;
  s.videoSize = null;
  if (s === engine) {
    if ((reason === 'disconnected' || reason === 'server-exited') && engine.serial) {
      engine.resumePhone = phoneIdOf(engine.serial);
      scheduleReconcile();
    } else if (reason !== 'restarting') {
      engine.resumePhone = null;
    }
    // scrcpy-server's cleanup turns the screen back on when the stream ends.
    engine.screenOff = false;
    broadcastToView(engine, { type: 'status', view: 'main', streaming: false, reason, background: backgroundInfo(), screenOff: false });
  } else if (isTile(s)) {
    if (reason === 'disconnected' || reason === 'server-exited') scheduleReconcile();
    if (reason !== 'restarting') broadcastToView(s, { type: 'status', view: s.kind, streaming: false, reason });
  } else {
    s.displayId = null;
    s.vdName = null;
    // A restart keeps viewers on the background view; the new display streams to them.
    if (reason === 'restarting') return;
    engine.defaultView = 'main';
    // Viewers that were watching the background display go back to the phone screen,
    // except while the whole worker is shutting down.
    for (const c of engine.clients) {
      if (c.view === 'background') {
        c.sendJson({ type: 'background-closed', reason });
        if (reason === 'shutdown') c.view = 'main';
        else setClientView(c, 'main');
      }
    }
    broadcastStatus();
  }
}

function stopScrcpy(reason = 'stopped') {
  stopSession(engine, reason);
}

function startScrcpy(requestedSerial) {
  return startSession(engine, requestedSerial);
}

function startBackground(requestedSerial) {
  return startSession(bg, requestedSerial || bg.serial || engine.serial);
}

// Collects scrcpy-server output lines; the background session reads its virtual display id
// from the "New display: WxH/dpi (id=N)" line.
function attachServerLog(s, srvProc, onLine) {
  // scrcpy-server writes INFO lines to stdout and WARN/ERROR lines (e.g. an unknown app) to stderr.
  for (const [stream, name] of [[srvProc.stdout, 'stdout'], [srvProc.stderr, 'stderr']]) {
    readline.createInterface({ input: stream }).on('line', (line) => {
      logErr(`scrcpy-${name}: ${line.trim()}`);
      s.serverLineSeq += 1;
      s.serverLines.push({ seq: s.serverLineSeq, line });
      if (s.serverLines.length > 60) s.serverLines.shift();
      onLine(line);
    });
  }
}

async function startSession(s, requestedSerial) {
  if (!SCRCPY_SERVER_PATH) {
    throw new Error(t('找不到 scrcpy-server：外掛內建的 bin/scrcpy-server 遺失，請重新安裝外掛。'));
  }
  const { device, devices } = await resolveSerial(requestedSerial || s.serial);
  engine.devices = devices;
  engine.lastActivityAt = Date.now();

  if (s.running && s.serial === device.serial && s.ctrlSock && !s.ctrlSock.destroyed) {
    return sessionInfo(s);
  }

  if (s.starting) {
    return await s.starting;
  }

  s.starting = (async () => {
    stopSession(s, 'restarting');

    const isBackground = s === bg;
    s.serial = device.serial;
    s.model = device.model;
    s.physScreen = device.screen || (await getScreenSize(device.serial));
    s.serverLines = [];

    // scrcpy-server parses scid as a signed 31-bit hex int and names its socket
    // "scrcpy_%08x", so the top bit must be clear and the value zero-padded.
    const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
    const adbPort = await getFreePort();
    s.scid = scid;
    s.adbPort = adbPort;

    // Each session runs its own copy of the server: with cleanup on, a server deletes its file
    // when it exits, and a shared path could be deleted under another session that is starting.
    const jarPath = `/data/local/tmp/android-live-${scid}.jar`;
    await execAdb(['-s', device.serial, 'push', SCRCPY_SERVER_PATH, jarPath], 15000);
    await execAdb(['-s', device.serial, 'forward', `tcp:${adbPort}`, `localabstract:scrcpy_${scid}`], 6000);

    const serverOptions = [
      `scid=${scid}`,
      'tunnel_forward=true',
      'audio=false',
      'video=true',
      'control=true',
      'video_codec=h264',
      'max_size=1080',
      'max_fps=60',
      'video_bit_rate=6000000',
      'video_codec_options=i-frame-interval=2',
      'send_dummy_byte=true',
      'send_device_meta=true',
      'send_frame_meta=true',
      // The cleanup process deletes the server file and turns the screen back on if this
      // session turned it off, even when the stream ends abruptly.
      'cleanup=true'
    ];
    if (isBackground) {
      s.vdName = `AndroidLive-${scid}`;
      serverOptions.push(
        'new_display=',
        `vd_name=${s.vdName}`,
        // The keyboard shows on the virtual display, not on the phone screen the user is using.
        'display_ime_policy=local',
        'power_on=false'
      );
    } else {
      serverOptions.push('power_on=true');
    }

    const srvArgs = [
      '-s', device.serial,
      'shell',
      [`CLASSPATH=${jarPath}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION, ...serverOptions].join(' ')
    ];

    const srvProc = spawn(ADB_BIN, srvArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    s.srvProc = srvProc;

    let resolveDisplay;
    const displayKnown = new Promise((resolve) => { resolveDisplay = resolve; });
    attachServerLog(s, srvProc, (line) => {
      const m = line.match(/New display: (\d+)x(\d+)\/\d+ \(id=(\d+)\)/);
      if (m && isBackground && s.srvProc === srvProc) {
        s.displayId = Number(m[3]);
        s.physScreen = { width: Number(m[1]), height: Number(m[2]) };
        resolveDisplay();
      }
    });

    // Wait for scrcpy-server to bind abstract socket and deliver dummy byte
    let videoSock = null;
    let initialChunk = null;
    for (let attempt = 0; attempt < 35; attempt += 1) {
      if (srvProc.exitCode !== null) {
        throw new Error(t('scrcpy-server 啟動失敗（exit={0}）', srvProc.exitCode));
      }
      let sock;
      try {
        sock = await connectTcp(adbPort, 1000);
      } catch {
        await sleep(100);
        continue;
      }
      const chunk = await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sock.off('data', onData);
          sock.off('close', onEnd);
          sock.off('error', onEnd);
          resolve(val);
        };
        const onData = (d) => finish(d);
        const onEnd = () => finish(null);
        const timer = setTimeout(() => { try { sock.destroy(); } catch {} finish(null); }, 1200);
        sock.once('data', onData);
        sock.once('close', onEnd);
        sock.once('error', onEnd);
      });
      if (chunk && chunk.length > 0) {
        videoSock = sock;
        initialChunk = chunk;
        break;
      }
      try { sock.destroy(); } catch {}
      await sleep(120);
    }

    if (!videoSock) {
      stopSession(s, 'connect-failed');
      throw new Error(t('無法連接手機端 scrcpy-server 視訊通道'));
    }

    const ctrlSock = await connectTcp(adbPort, 3000);
    // Device-to-host messages: clipboard changes on the phone (autosync), clipboard acks, UHID output.
    // Both sessions report the same phone clipboard; onDeviceClipboard drops the repeat.
    ctrlSock.on('data', createDeviceMessageParser(onDeviceClipboard));
    ctrlSock.on('error', () => {});

    s.videoSock = videoSock;
    s.ctrlSock = ctrlSock;

    let buf = initialChunk.subarray(1); // skip dummy byte 0x00
    let headerDone = false;
    let resolveVideoSize;
    const videoSizeKnown = new Promise((resolve) => { resolveVideoSize = resolve; });

    const parseStream = () => {
      if (!headerDone) {
        if (buf.length < 68) return;
        const devName = buf.subarray(0, 64).toString('utf8').replace(/\0+$/, '');
        if (devName) s.model = devName;
        buf = buf.subarray(68); // 64B name + 4B codec id
        headerDone = true;
      }

      while (buf.length >= 12) {
        const b0 = buf[0];
        if ((b0 & 0x80) !== 0) {
          // PACKET_FLAG_SESSION: 12 bytes total = [flags u32][w u32][h u32]
          const w = buf.readUInt32BE(4);
          const h = buf.readUInt32BE(8);
          buf = buf.subarray(12);
          if (w > 0 && h > 0) {
            // An MP4 track keeps one picture size; a rotation ends the recording.
            if (s.videoSize && (s.videoSize.width !== w || s.videoSize.height !== h)) stopRecordingFor(s, 'rotated');
            s.videoSize = { width: w, height: h };
            // If orientation flipped, update physical aspect match
            const physLong = Math.max(s.physScreen.width, s.physScreen.height);
            const physShort = Math.min(s.physScreen.width, s.physScreen.height);
            if (w > h) {
              s.physScreen = { width: physLong, height: physShort };
            } else {
              s.physScreen = { width: physShort, height: physLong };
            }
            broadcastVideo(s, encodeVideoMetaFrame(w, h, s.physScreen.width, s.physScreen.height));
            resolveVideoSize();
          }
          continue;
        }

        const isConfig = (b0 & 0x40) !== 0;
        const isKey = (b0 & 0x20) !== 0;
        const ptsAndFlags = buf.readBigUInt64BE(0);
        const size = buf.readUInt32BE(8);
        if (buf.length < 12 + size) break;

        const payload = Buffer.from(buf.subarray(12, 12 + size));
        buf = buf.subarray(12 + size);

        const wsFrame = encodeH264Frame(isConfig, isKey, ptsAndFlags, payload);
        if (isConfig) {
          s.configFrame = wsFrame;
        } else if (isKey) {
          s.lastKeyFrame = wsFrame;
        }
        broadcastVideo(s, wsFrame);
        if (recording && recording.session === s) {
          recording.rec.video(isConfig, isKey, Number(ptsAndFlags & PTS_MASK), payload);
        }
      }
    };

    videoSock.on('data', (chunk) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      parseStream();
    });

    const onDisconnect = () => {
      if (s.videoSock === videoSock) {
        stopSession(s, 'disconnected');
      }
    };
    videoSock.on('close', onDisconnect);
    videoSock.on('error', onDisconnect);
    srvProc.on('close', () => {
      if (s.srvProc === srvProc) stopSession(s, 'server-exited');
    });

    parseStream();

    // Touch coordinates are only accepted by scrcpy-server when they carry the exact
    // current video size, so the stream is not ready until the device reports it.
    const ready = isBackground ? Promise.all([videoSizeKnown, displayKnown]) : videoSizeKnown;
    const sizeTimeout = sleep(5000).then(() => 'timeout');
    if ((await Promise.race([ready, sizeTimeout])) === 'timeout' || s.videoSock !== videoSock) {
      if (s.videoSock === videoSock) stopSession(s, 'no-video-size');
      throw new Error(isBackground
        ? t('背景畫面建立失敗：手機沒有回報虛擬畫面（需要 Android 10 以上）')
        : t('scrcpy-server 未回報畫面尺寸，即時畫面啟動失敗'));
    }
    s.running = true;
    startDeviceTracker();
    if (s === engine) {
      if (audioWanted()) syncAudio().catch(() => {});
      engine.resumePhone = null;
      engine.screenOff = false;
      if (clipboard.pushToDevice) startHostClipboardWatcher();
    }

    broadcastStatus();

    return sessionInfo(s);
  })();

  try {
    return await s.starting;
  } finally {
    s.starting = null;
  }
}

// ============================================================================
// Phone audio (Android 11+). A separate audio-only scrcpy session runs for the main stream's
// phone while a sidebar wants sound. Its Opus packets go to those sidebars, which decode and
// play them, and into a recording of that phone. With scrcpy's default audio source the phone
// itself stays silent while its sound is forwarded.
// ============================================================================
const PTS_MASK = 0x1fffffffffffffffn;
const audio = {
  serial: null,
  scid: null,
  adbPort: null,
  srvProc: null,
  sock: null,
  running: false,
  starting: null,
  configFrame: null, // OpusHead as a viewer frame, for sidebars that turn sound on later
  opusHead: null,
  error: ''
};

function encodeAudioFrame(isConfig, pts, payload) {
  const buf = Buffer.allocUnsafe(10 + payload.length);
  buf[0] = 0x03;
  buf[1] = isConfig ? 1 : 0;
  buf.writeBigUInt64BE(pts, 2);
  payload.copy(buf, 10);
  return buf;
}

function audioWanted() {
  for (const c of engine.clients) {
    if (c.audio) return true;
  }
  return false;
}

function audioStateMessage(client) {
  return { type: 'audio-state', on: Boolean(client && client.audio), running: audio.running, error: audio.error };
}

function broadcastAudioState() {
  for (const c of engine.clients) c.sendJson(audioStateMessage(c));
}

function stopAudio() {
  audio.running = false;
  if (audio.sock) {
    try { audio.sock.destroy(); } catch {}
    audio.sock = null;
  }
  if (audio.srvProc) {
    try { audio.srvProc.kill('SIGKILL'); } catch {}
    audio.srvProc = null;
  }
  if (audio.adbPort && audio.serial) {
    execAdb(['-s', audio.serial, 'forward', '--remove', `tcp:${audio.adbPort}`], 3000).catch(() => {});
  }
  audio.adbPort = null;
  audio.configFrame = null;
  audio.opusHead = null;
}

// Starts (or moves) phone audio to the main stream's phone when a sidebar wants it, and stops
// it when none does.
async function syncAudio() {
  if (audio.starting) {
    await audio.starting.catch(() => {});
  }
  if (!audioWanted() || !engine.running) {
    if (audio.running || audio.srvProc) {
      stopAudio();
      broadcastAudioState();
    }
    return;
  }
  if (audio.running && audio.serial === engine.serial) return;
  audio.starting = startAudio(engine.serial);
  try {
    await audio.starting;
    audio.error = '';
  } catch (err) {
    stopAudio();
    audio.error = err.message;
    logErr(`phone audio failed: ${err.message}`);
  } finally {
    audio.starting = null;
    broadcastAudioState();
  }
}

async function startAudio(serial) {
  stopAudio();
  audio.serial = serial;
  const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0');
  const adbPort = await getFreePort();
  audio.scid = scid;
  audio.adbPort = adbPort;
  const jarPath = `/data/local/tmp/android-live-${scid}.jar`;
  await execAdb(['-s', serial, 'push', SCRCPY_SERVER_PATH, jarPath], 15000);
  await execAdb(['-s', serial, 'forward', `tcp:${adbPort}`, `localabstract:scrcpy_${scid}`], 6000);
  const options = [
    `scid=${scid}`,
    'tunnel_forward=true',
    'video=false',
    'audio=true',
    'control=false',
    'audio_codec=opus',
    'audio_bit_rate=128000',
    'send_dummy_byte=true',
    'send_device_meta=false',
    'send_frame_meta=true',
    'send_codec_meta=true',
    'power_on=false',
    'cleanup=true'
  ];
  const srvProc = spawn(ADB_BIN, [
    '-s', serial, 'shell',
    [`CLASSPATH=${jarPath}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION, ...options].join(' ')
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  audio.srvProc = srvProc;
  const lines = [];
  const onLine = (d) => {
    for (const line of d.toString('utf8').split('\n')) if (line.trim()) lines.push(line.trim());
  };
  srvProc.stdout.on('data', onLine);
  srvProc.stderr.on('data', onLine);

  // The first bytes are the dummy byte and the codec id: "opus", or 0 / 1 when the phone cannot
  // capture audio.
  let sock = null;
  let head = Buffer.alloc(0);
  for (let attempt = 0; attempt < 35 && !sock; attempt += 1) {
    if (srvProc.exitCode !== null) break;
    let candidate;
    try {
      candidate = await connectTcp(adbPort, 1000);
    } catch {
      await sleep(100);
      continue;
    }
    head = await new Promise((resolve) => {
      let got = Buffer.alloc(0);
      const done = (val) => {
        clearTimeout(timer);
        candidate.removeAllListeners('data');
        resolve(val);
      };
      const timer = setTimeout(() => done(got), 3000);
      candidate.on('data', (d) => {
        got = Buffer.concat([got, d]);
        if (got.length >= 5) done(got);
      });
      candidate.once('close', () => done(got));
    });
    if (head.length >= 5) sock = candidate;
    else {
      try { candidate.destroy(); } catch {}
      await sleep(120);
    }
  }
  if (!sock) {
    const why = lines.find((l) => /ERROR|WARN/.test(l));
    throw new Error(why ? t('手機聲音無法啟動：{0}', why.replace(/^\[server\]\s*/, '')) : t('手機聲音無法啟動'));
  }
  const codecId = head.readUInt32BE(1);
  if (codecId === 0 || codecId === 1) {
    try { sock.destroy(); } catch {}
    const why = lines.find((l) => /WARN|ERROR/.test(l)) || '';
    throw new Error(codecId === 0 || /not supported|Android 11/i.test(why)
      ? t('這支手機不能把聲音傳到電腦（需要 Android 11 以上）')
      : t('手機拒絕擷取聲音{0}', why ? `: ${why.replace(/^\[server\]\s*/, '')}` : ''));
  }
  audio.sock = sock;
  audio.running = true;

  let buf = head.subarray(5);
  const parse = () => {
    while (buf.length >= 12) {
      const flags = buf.readBigUInt64BE(0);
      const size = buf.readUInt32BE(8);
      if (buf.length < 12 + size) break;
      const payload = Buffer.from(buf.subarray(12, 12 + size));
      buf = buf.subarray(12 + size);
      const isConfig = (flags & (1n << 62n)) !== 0n;
      const pts = flags & PTS_MASK;
      const frame = encodeAudioFrame(isConfig, isConfig ? 0n : pts, payload);
      if (isConfig) {
        audio.configFrame = frame;
        audio.opusHead = payload;
      }
      for (const c of engine.clients) {
        if (c.audio) c.sendBinary(frame);
      }
      if (recording && recording.withAudio) recording.rec.audio(isConfig, Number(pts), payload);
    }
  };
  sock.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    parse();
  });
  parse();
  const onEnd = () => {
    if (audio.sock !== sock) return;
    stopAudio();
    broadcastAudioState();
    // The connection may have moved (USB unplugged); sound follows the main stream.
    setTimeout(() => syncAudio().catch(() => {}), 1500);
  };
  sock.on('close', onEnd);
  sock.on('error', onEnd);
  srvProc.on('close', onEnd);
}

function setClientAudio(client, on) {
  client.audio = Boolean(on);
  client.sendJson(audioStateMessage(client));
  if (client.audio && audio.running && audio.configFrame) client.sendBinary(audio.configFrame);
  syncAudio().catch(() => {});
}

// ============================================================================
// Recording to an MP4 file on the Desktop, straight from the H.264 stream (no re-encoding).
// Phone audio is included when it is on for that phone when the recording starts.
// ============================================================================
let recording = null; // { rec, session, withAudio, file }

function recordFileName(date) {
  const p = (n) => String(n).padStart(2, '0');
  return t('Android 錄影') + ` ${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
    + `${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}.mp4`;
}

function recordingMessage(extra = {}) {
  return {
    type: 'recording',
    active: Boolean(recording),
    view: recording ? recording.session.kind : '',
    serial: recording ? recording.session.serial : '',
    startedAt: recording ? recording.rec.startedAt : 0,
    withAudio: Boolean(recording && recording.withAudio),
    ...extra
  };
}

// OneDrive moves the Desktop on Windows, and Linux may name it in the user's language.
async function recordingFolder() {
  const desktops = [path.join(os.homedir(), 'Desktop')];
  if (process.env.OneDrive) desktops.push(path.join(process.env.OneDrive, 'Desktop'));
  for (const dir of desktops) {
    const stat = await fs.promises.stat(dir).catch(() => null);
    if (stat && stat.isDirectory()) return { dir, onDesktop: true };
  }
  return { dir: os.homedir(), onDesktop: false };
}

async function startRecording(s) {
  if (recording) throw new Error(t('已經在錄影了，先停止目前的錄影'));
  if (!s.running || !s.videoSize) throw new Error(t('即時畫面還沒開始，沒辦法錄影'));
  const withAudio = audio.running && samePhone(audio.serial, s.serial);
  const { dir, onDesktop } = await recordingFolder();
  // Reserve a free name; the recorder then writes the file.
  const file = await writeUniqueFile(dir, recordFileName(new Date()), Buffer.alloc(0));
  const rec = new StreamRecorder(file, s.videoSize, withAudio);
  if (withAudio && audio.opusHead) rec.audio(true, 0, audio.opusHead);
  try {
    await rec.start();
  } catch (err) {
    await fs.promises.unlink(file).catch(() => {});
    throw err;
  }
  recording = { rec, session: s, withAudio, file, onDesktop };
  // A fresh SPS/PPS and keyframe right away, so the file starts now.
  sendControlTo(s, buildSimpleControlMsg(RESET_VIDEO));
  broadcastJson(recordingMessage());
  return { file, withAudio, view: s.kind, serial: s.serial };
}

async function stopRecording(reason = 'stopped') {
  const r = recording;
  if (!r) throw new Error(t('目前沒有在錄影'));
  if (r.session.running && reason !== 'stream-ended' && reason !== 'rotated') {
    // A last keyframe so a still picture lasts until now instead of ending at its last change.
    const keyframe = r.rec.nextKeyframe();
    sendControlTo(r.session, buildSimpleControlMsg(RESET_VIDEO));
    await Promise.race([keyframe, sleep(1200)]);
  }
  if (recording !== r) throw new Error(t('錄影已經停止'));
  recording = null;
  try {
    const result = await r.rec.stop();
    const out = { ...result, name: path.basename(result.file), withAudio: r.withAudio, onDesktop: r.onDesktop, reason };
    broadcastJson(recordingMessage({ saved: out }));
    return out;
  } catch (err) {
    await fs.promises.unlink(r.file).catch(() => {});
    broadcastJson(recordingMessage({ failed: err.message, reason }));
    throw err;
  }
}

function stopRecordingFor(s, reason) {
  if (recording && recording.session === s) stopRecording(reason).catch((err) => logErr(`recording: ${err.message}`));
}

// ============================================================================
// Files dropped on the sidebar go to the phone (HTTP upload, streamed to a temp file).
// ============================================================================
const transfer = createTransfer({ execAdb });

async function receiveUpload(req, res, urlObj) {
  const reply = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'android-live-upload-'));
  const name = transfer.safeName(urlObj.searchParams.get('name'));
  const local = path.join(dir, name);
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(local);
      req.pipe(out);
      out.on('finish', resolve);
      out.on('error', reject);
      req.on('error', reject);
      req.on('aborted', () => reject(new Error(t('上傳中斷'))));
    });
    const { device } = await resolveSerial(urlObj.searchParams.get('serial') || engine.serial);
    const result = await transfer.send(device.serial, local, name);
    reply(200, { ok: true, ...result });
  } catch (err) {
    reply(200, { ok: false, message: err.message });
  } finally {
    fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ============================================================================
// Local Loopback HTTP + WebSocket Server (for task.html iframe)
// ============================================================================
const STATIC_FILES = {
  '/i18n.js': { file: 'i18n.js', mime: 'application/javascript; charset=utf-8' },
  '/viewer': { file: 'viewer.html', mime: 'text/html; charset=utf-8' },
  '/viewer.css': { file: 'viewer.css', mime: 'text/css; charset=utf-8' },
  '/viewer.js': { file: 'viewer.js', mime: 'application/javascript; charset=utf-8' }
};

function isLoopbackAddr(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Null for a request target that is not a URL, such as "//".
function requestUrl(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    return null;
  }
}

async function ensureHttpServer() {
  if (engine.httpServer && engine.httpPort) {
    return { port: engine.httpPort, token: engine.httpToken };
  }
  const server = http.createServer((req, res) => {
    if (!isLoopbackAddr(req.socket.remoteAddress)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const urlObj = requestUrl(req);
    if (!urlObj) {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (urlObj.pathname === '/upload') {
      if (req.method !== 'POST' || urlObj.searchParams.get('token') !== engine.httpToken) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      receiveUpload(req, res, urlObj).catch((err) => {
        logErr(`upload failed: ${err.message}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    const entry = STATIC_FILES[urlObj.pathname];
    if (!entry) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    if (urlObj.pathname === '/viewer' && urlObj.searchParams.get('token') !== engine.httpToken) {
      res.writeHead(403);
      res.end('Invalid token');
      return;
    }
    const fullPath = path.join(PKG_DIR, entry.file);
    fs.readFile(fullPath, (err, content) => {
      if (err) {
        res.writeHead(500);
        res.end('Read error');
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry.mime,
        'Cache-Control': 'no-store'
      });
      res.end(content);
    });
  });

  server.on('upgrade', (req, socket) => {
    if (!isLoopbackAddr(socket.remoteAddress)) {
      socket.destroy();
      return;
    }
    const urlObj = requestUrl(req);
    if (!urlObj || urlObj.pathname !== '/ws' || urlObj.searchParams.get('token') !== engine.httpToken) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const client = new WsClient(socket);
    // A multi-phone tile page names its phone; the sidebar page follows the default view.
    const tileSerial = urlObj.searchParams.get('tile') || '';
    client.view = engine.defaultView === 'background' && bg.running ? 'background' : 'main';
    engine.clients.add(client);
    engine.lastActivityAt = Date.now();

    client.onClose = (c) => {
      engine.clients.delete(c);
      releaseUnwatchedTiles();
      if (c.audio) syncAudio().catch(() => {});
    };

    client.onMessage = (kind, payload) => {
      engine.lastActivityAt = Date.now();
      // Input from a viewer goes to the display that viewer is showing.
      const s = sessionFor(client.view);
      if (kind === 'binary') {
        // Before the stream reports its size, scrcpy-server would drop the event anyway.
        if (payload.length === 0 || !s.videoSize) return;
        const op = payload[0];
        if (op === 0x10 && payload.length >= 7) {
          // Ultra-fast binary touch: [0x10][action][pointerId][x u16][y u16]
          const action = payload[1];
          const pointerId = payload[2];
          const x = payload.readUInt16BE(3);
          const y = payload.readUInt16BE(5);
          sendControlTo(s, buildTouchMsg(action, pointerId, x, y, s.videoSize.width, s.videoSize.height));
          mirrorInput(s, (phone) => {
            const tx = Math.round((x * phone.videoSize.width) / s.videoSize.width);
            const ty = Math.round((y * phone.videoSize.height) / s.videoSize.height);
            sendControlTo(phone, buildTouchMsg(action, pointerId, tx, ty, phone.videoSize.width, phone.videoSize.height));
          });
        } else if (op === 0x11 && payload.length >= 9) {
          // Ultra-fast binary scroll: [0x11][x u16][y u16][hScroll i16/100][vScroll i16/100]
          const x = payload.readUInt16BE(1);
          const y = payload.readUInt16BE(3);
          const hs = payload.readInt16BE(5) / 100;
          const vs = payload.readInt16BE(7) / 100;
          sendControlTo(s, buildScrollMsg(x, y, s.videoSize.width, s.videoSize.height, hs, vs));
          mirrorInput(s, (phone) => {
            const tx = Math.round((x * phone.videoSize.width) / s.videoSize.width);
            const ty = Math.round((y * phone.videoSize.height) / s.videoSize.height);
            sendControlTo(phone, buildScrollMsg(tx, ty, phone.videoSize.width, phone.videoSize.height, hs, vs));
          });
        }
        return;
      }

      // Text JSON control message
      let msg;
      try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }

      if (msg.type === 'key' && msg.key) {
        const kc = KEYCODE_MAP[String(msg.key).toUpperCase()];
        if (kc !== undefined) {
          sendControlTo(s, buildKeycodeMsg(0, kc));
          sendControlTo(s, buildKeycodeMsg(1, kc));
          mirrorInput(s, (phone) => {
            sendControlTo(phone, buildKeycodeMsg(0, kc));
            sendControlTo(phone, buildKeycodeMsg(1, kc));
          });
        }
      } else if (msg.type === 'text' && msg.text) {
        typeTextOnDevice(String(msg.text), s);
        mirrorInput(s, (phone) => typeTextOnDevice(String(msg.text), phone));
      } else if (msg.type === 'copy' || msg.type === 'cut') {
        // The server injects COPY/CUT; autosync then reports the new clipboard text.
        sendControlTo(s, buildGetClipboardMsg(msg.type === 'copy' ? 1 : 2));
      } else if (msg.type === 'screenshot') {
        takeUserScreenshot(msg.target === 'clipboard' ? 'clipboard' : 'desktop', s)
          .then((result) => client.sendJson({ type: 'screenshot', ok: true, ...result }))
          .catch((err) => client.sendJson({ type: 'screenshot', ok: false, message: err.message }));
      } else if (msg.type === 'clipboard-push') {
        setClipboardPush(Boolean(msg.enabled));
      } else if (msg.type === 'paste') {
        pasteHostClipboard(s).catch((err) => {
          client.sendJson({ type: 'error', message: t('讀取電腦剪貼簿失敗：{0}', err.message) });
        });
        mirrorInput(s, (phone) => pasteHostClipboard(phone).catch(() => {}));
      } else if (msg.type === 'reset-video') {
        if (!sendControlTo(s, buildSimpleControlMsg(RESET_VIDEO)) && s === engine) {
          startScrcpy(engine.serial).catch(() => {});
        }
      } else if (msg.type === 'rotate') {
        sendControlTo(s, buildSimpleControlMsg(ROTATE_DEVICE));
      } else if (msg.type === 'wifi-open') {
        client.sendJson(wifiStateMessage());
        wireless.startQr()
          .then((qr) => client.sendJson({ type: 'wifi-qr', state: 'image', ...qr }))
          .catch((err) => client.sendJson({ type: 'wifi-qr', state: 'unavailable', message: err.message }));
      } else if (msg.type === 'wifi-close') {
        wireless.cancelQr();
      } else if (msg.type === 'wifi-usb' || msg.type === 'wifi-connect' || msg.type === 'wifi-pair' || msg.type === 'wifi-disconnect') {
        const action = msg.type;
        const run = action === 'wifi-disconnect'
          ? wifiDisconnect(String(msg.address || ''))
          : wifiConnect(action === 'wifi-usb'
            ? { serial: msg.serial }
            : { address: msg.address, pairing_code: action === 'wifi-pair' ? msg.code : undefined });
        run
          .then((result) => {
            client.sendJson({ type: 'wifi-result', action, ok: true, ...result });
            client.sendJson(wifiStateMessage());
          })
          .catch((err) => client.sendJson({ type: 'wifi-result', action, ok: false, message: err.message }));
      } else if (msg.type === 'set-view' && msg.view === 'none') {
        setClientView(client, 'none');
      } else if (msg.type === 'set-view') {
        engine.defaultView = msg.view === 'background' ? 'background' : 'main';
        setClientView(client, engine.defaultView);
      } else if (msg.type === 'sync-input') {
        setSyncInput(msg.enabled);
      } else if (msg.type === 'audio') {
        setClientAudio(client, msg.enabled);
      } else if (msg.type === 'record') {
        const run = msg.action === 'stop' ? stopRecording('user') : startRecording(s);
        run.catch((err) => client.sendJson({ type: 'error', message: err.message }));
      } else if (msg.type === 'close-background') {
        stopSession(bg, 'user-stop');
      } else if (msg.type === 'screen-power') {
        setScreenPower(msg.on !== false).catch((err) => {
          client.sendJson({ type: 'error', message: t('切換手機螢幕失敗：{0}', err.message) });
        });
      } else if (msg.type === 'select-device' && msg.serial) {
        // Picking a phone uses its preferred connection (USB while plugged in).
        const entry = engine.devices.find((d) => d.connections && d.connections.some((c) => c.serial === msg.serial));
        startScrcpy(entry ? entry.serial : msg.serial).catch((err) => {
          client.sendJson({ type: 'error', message: err.message });
        });
      } else if (msg.type === 'refresh-devices') {
        for (const id of [...simCache.keys()]) forgetSims(id);
        listDevices().then((devices) => {
          engine.devices = devices;
          client.sendJson(statusMessage(client.view));
        }).catch((err) => client.sendJson({ type: 'error', message: t('讀取裝置清單失敗：{0}', err.message) }));
      } else if (msg.type === 'set-sim-number' && msg.serial) {
        setSimNumber(String(msg.serial), msg.slot, msg.number)
          .then(() => refreshDevicesAndBroadcast())
          .catch((err) => client.sendJson({ type: 'error', message: t('儲存號碼失敗：{0}', err.message) }));
      } else if (msg.type === 'reread-sims' && msg.serial) {
        forgetSims(phoneIdOf(String(msg.serial)));
        refreshDevicesAndBroadcast();
      } else if (msg.type === 'rename-device' && msg.serial) {
        setDeviceAlias(String(msg.serial), msg.name)
          .then(() => listDevices())
          .then((devices) => {
            engine.devices = devices;
            broadcastStatus();
          })
          .catch((err) => client.sendJson({ type: 'error', message: t('改名失敗：{0}', err.message) }));
      }
    };

    // Send immediate status + cached video meta + SPS/PPS + keyframe!
    if (!tileSerial) client.sendJson(statusMessage(client.view));
    client.sendJson(clipboardPushState());
    client.sendJson({ type: 'sync-input', enabled: engine.syncInput });
    client.sendJson(audioStateMessage(client));
    client.sendJson(recordingMessage());
    if (engine.openWifiOnConnect && !tileSerial) {
      engine.openWifiOnConnect = false;
      client.sendJson({ type: 'open-wifi-sheet' });
    }

    if (tileSerial) {
      attachTileClient(client, tileSerial);
    } else if (client.view === 'background') {
      // Watching the background display must not wake the phone screen the user may not be using.
      sendSessionInit(client, bg);
    } else if (engine.running) {
      sendSessionInit(client, engine);
    } else {
      startScrcpy(engine.serial).catch((err) => {
        client.sendJson({ type: 'error', message: err.message });
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      engine.httpServer = server;
      engine.httpPort = server.address().port;
      resolve();
    });
    server.on('error', reject);
  });

  return { port: engine.httpPort, token: engine.httpToken };
}

function getViewerUrl() {
  return `http://127.0.0.1:${engine.httpPort}/viewer?token=${engine.httpToken}&lang=${encodeURIComponent(currentLocale())}`;
}

// ============================================================================
// UI elements (accessibility tree) for the agent
//
// bin/android-live-ui.dex (built from helper/AndroidLiveUiDump.java) runs on the phone through
// app_process and prints the visible elements of one display as JSON. Unlike `uiautomator dump`
// it does not wait a full second for the screen to go idle, keeps the user's accessibility
// services running, and can read the background virtual display.
// ============================================================================
const UI_HELPER_DEX = path.join(PKG_DIR, 'bin', 'android-live-ui.dex');
const UI_HELPER_REMOTE = '/data/local/tmp/android-live-ui.dex';
const UI_ELEMENTS_MAX = 400;
const UI_ACTION_FLAGS = { c: 'click', l: 'long_click', s: 'scroll', e: 'edit', k: 'check' };
const UI_STATE_FLAGS = { K: 'checked', S: 'selected', F: 'focused', d: 'disabled', p: 'password' };

function runUiHelper(serial, displayId) {
  return new Promise((resolve, reject) => {
    const command = `CLASSPATH=${UI_HELPER_REMOTE} app_process / AndroidLiveUiDump --display ${displayId} --max ${UI_ELEMENTS_MAX}`;
    execFile(ADB_BIN, ['-s', serial, 'shell', command], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      // The helper reports its own failures as {"error": ...} with a non-zero exit code.
      const line = String(stdout || '').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
      if (!line) {
        reject(new Error(t('讀取畫面元素失敗：{0}', String(stderr || (err && err.message) || t('手機沒有回傳結果')).trim().slice(0, 300))));
        return;
      }
      let result;
      try {
        result = JSON.parse(line);
      } catch {
        reject(new Error(t('讀取畫面元素失敗：手機回傳的資料無法解析')));
        return;
      }
      if (result.error) {
        const busy = /already registered|already connected/i.test(result.error);
        reject(new Error(busy
          ? t('讀取畫面元素失敗：手機上有其他自動化工具（例如 uiautomator）正在使用，請稍後再試')
          : t('讀取畫面元素失敗：{0}', result.error)));
        return;
      }
      resolve(result);
    });
  });
}

function shortClassName(cls) {
  return cls ? cls.slice(cls.lastIndexOf('.') + 1) : '';
}

function shortResourceId(rid) {
  if (!rid) return '';
  const i = rid.indexOf(':id/');
  return i >= 0 ? rid.slice(i + 4) : rid;
}

async function getUiElements(session, serial, displayId) {
  if (!fs.existsSync(UI_HELPER_DEX)) {
    throw new Error(t('找不到 bin/android-live-ui.dex，請重新安裝外掛。'));
  }
  const started = Date.now();
  // The file is small; pushing it every time keeps it current after plugin updates.
  await execAdb(['-s', serial, 'push', UI_HELPER_DEX, UI_HELPER_REMOTE], 10000);
  const raw = await runUiHelper(serial, displayId);

  const elements = raw.nodes.map((n, i) => {
    const [left, top, right, bottom] = n.b;
    const flags = String(n.f || '');
    const actions = [...flags].map((c) => UI_ACTION_FLAGS[c]).filter(Boolean);
    const state = [...flags].map((c) => UI_STATE_FLAGS[c]).filter(Boolean);
    const el = { i };
    if (n.text) el.text = n.text;
    if (n.desc) el.desc = n.desc;
    if (n.hint) el.hint = n.hint;
    if (n.label) el.label = n.label;
    if (n.rid) el.id = shortResourceId(n.rid);
    el.class = shortClassName(n.cls);
    el.bounds = [left, top, right, bottom];
    el.center = [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
    if (actions.length) el.actions = actions;
    if (state.length) el.state = state;
    if (n.w > 0) el.window = raw.windows[n.w] ? raw.windows[n.w].type : 'other';
    return el;
  });

  const appWindow = raw.windows.find((w) => w.type === 'application' && w.pkg);
  return {
    serial,
    display: session.kind,
    displayId,
    screen: session === bg ? bg.physScreen : (engine.serial === serial && engine.physScreen) || (await getScreenSize(serial)),
    app: appWindow ? appWindow.pkg : '',
    windows: raw.windows.map((w) => ({ type: w.type, package: w.pkg || '', title: w.title || '', focused: w.focused })),
    elements,
    truncated: Boolean(raw.truncated),
    tookMs: Date.now() - started,
    note: t('bounds/center 為該畫面的像素座標，可直接用於 tap / swipe（同一個 display）。')
  };
}

// ============================================================================
// Phone screen power (screen off while the stream keeps working)
// ============================================================================
const SET_DISPLAY_POWER = 10;

async function setScreenPower(on, serial) {
  // The phone screen is controlled through a stream session; scrcpy turns the screen back on
  // when that session ends, so it can never stay dark after the stream is gone.
  if (!anyRunningSession() || (serial && !samePhone(engine.serial, serial) && !samePhone(bg.serial, serial))) {
    await startScrcpy(serial);
  }
  const s = serial && bg.running && samePhone(bg.serial, serial) && !(engine.running && samePhone(engine.serial, serial)) ? bg : anyRunningSession();
  if (!sendControlTo(s, Buffer.from([SET_DISPLAY_POWER, on ? 1 : 0]))) {
    throw new Error(t('控制通道未連線，無法切換手機螢幕'));
  }
  engine.screenOff = !on;
  broadcastStatus();
  return { ok: true, serial: s.serial, screenOn: on };
}

// ============================================================================
// Background display (scrcpy virtual display)
// ============================================================================
const START_APP = 16;

async function launchOnBackground(pkg) {
  const nameBuf = Buffer.from(pkg, 'utf8');
  if (nameBuf.length > 255) throw new Error(t('package name 太長'));
  const since = bg.serverLineSeq;
  if (!sendControlTo(bg, Buffer.concat([Buffer.from([START_APP, nameBuf.length]), nameBuf]))) {
    throw new Error(t('背景畫面的控制通道未連線'));
  }
  // scrcpy starts the app asynchronously and only reports problems in its log.
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await sleep(150);
    const log = bg.serverLines.filter((l) => l.seq > since).map((l) => l.line).join('\n');
    if (log.includes(`No app found for package "${pkg}"`)) {
      throw new Error(t('手機上沒有安裝 {0}', pkg));
    }
    if (log.includes(`[${pkg}] on display`)) break;
  }
  await sleep(600);
  return getTopAppOnDisplay(bg.serial, bg.displayId);
}

// ============================================================================
// High-Speed Agent Actions (Directly over scrcpy Control Socket!)
// ============================================================================
function physToVideo(x, y, phys, video) {
  const vx = (Number(x) / Math.max(1, phys.width)) * video.width;
  const vy = (Number(y) / Math.max(1, phys.height)) * video.height;
  return {
    vx: Math.max(0, Math.min(video.width - 1, Math.round(vx))),
    vy: Math.max(0, Math.min(video.height - 1, Math.round(vy)))
  };
}

async function ensureActiveForInput(serial) {
  if (!engine.running || (serial && !samePhone(engine.serial, serial))) {
    await startScrcpy(serial);
  }
}

// display: 'main' (the phone screen) or 'background' (the agent's virtual display). When the
// caller does not say, actions go to the background display while one is open for that phone,
// so an agent working in the background never touches the screen the user is using.
async function resolveActionSession(params) {
  let display = params.display;
  if (display !== 'main' && display !== 'background') {
    display = bg.running && (!params.serial || samePhone(params.serial, bg.serial)) ? 'background' : 'main';
  }
  if (display === 'background') {
    if (!bg.running || (params.serial && !samePhone(bg.serial, params.serial))) {
      await startBackground(params.serial);
    }
    return bg;
  }
  // A phone shown in the multi-phone view is driven through its own stream.
  const running = phoneSession(params.serial);
  if (running) return running;
  await ensureActiveForInput(params.serial);
  return engine;
}

function coordinate(params, name) {
  const value = params[name] == null ? NaN : Math.round(Number(params[name]));
  if (!Number.isFinite(value)) throw new Error(t('座標 {0} 必須是數字', name));
  return value;
}

async function handleInput(params) {
  const s = await resolveActionSession(params);
  const serial = s.serial;
  // Snapshot the sizes once: a stream stop mid-gesture clears videoSize.
  const video = s.videoSize;
  const phys = s.physScreen;
  const kind = params.kind;
  const source = params.source || 'agent';
  const display = s.kind;
  engine.lastActivityAt = Date.now();

  if (kind === 'tap') {
    const x = coordinate(params, 'x');
    const y = coordinate(params, 'y');
    const { vx, vy } = physToVideo(x, y, phys, video);
    broadcastToView(s, {
      type: 'action',
      source,
      kind: 'tap',
      nx: x / Math.max(1, phys.width),
      ny: y / Math.max(1, phys.height),
      label: `Agent Tap (${x}, ${y})`
    });
    sendControlTo(s, buildTouchMsg(0, 10, vx, vy, video.width, video.height));
    await sleep(30);
    sendControlTo(s, buildTouchMsg(1, 10, vx, vy, video.width, video.height));
    return { ok: true, serial, display, transport: 'scrcpy', x, y };
  }

  if (kind === 'swipe') {
    const x1 = coordinate(params, 'x1');
    const y1 = coordinate(params, 'y1');
    const x2 = coordinate(params, 'x2');
    const y2 = coordinate(params, 'y2');
    const dur = Math.max(60, Math.min(2000, Math.round(Number(params.duration_ms || 260))));
    const p1 = physToVideo(x1, y1, phys, video);
    const p2 = physToVideo(x2, y2, phys, video);
    broadcastToView(s, {
      type: 'action',
      source,
      kind: 'swipe',
      nx1: x1 / Math.max(1, phys.width),
      ny1: y1 / Math.max(1, phys.height),
      nx2: x2 / Math.max(1, phys.width),
      ny2: y2 / Math.max(1, phys.height),
      label: 'Agent Swipe'
    });
    const steps = Math.max(6, Math.min(24, Math.round(dur / 16)));
    const stepMs = Math.max(8, Math.round(dur / steps));
    sendControlTo(s, buildTouchMsg(0, 10, p1.vx, p1.vy, video.width, video.height));
    for (let i = 1; i <= steps; i += 1) {
      await sleep(stepMs);
      const progress = i / steps;
      const cx = Math.round(p1.vx + (p2.vx - p1.vx) * progress);
      const cy = Math.round(p1.vy + (p2.vy - p1.vy) * progress);
      sendControlTo(s, buildTouchMsg(2, 10, cx, cy, video.width, video.height));
    }
    await sleep(16);
    sendControlTo(s, buildTouchMsg(1, 10, p2.vx, p2.vy, video.width, video.height));
    return { ok: true, serial, display, transport: 'scrcpy', x1, y1, x2, y2, duration_ms: dur };
  }

  if (kind === 'key') {
    const keyName = String(params.key || '').toUpperCase();
    const kc = KEYCODE_MAP[keyName];
    if (kc === undefined) throw new Error(t('不支援的按鍵：{0}', keyName));
    broadcastToView(s, { type: 'action', source, kind: 'key', key: keyName, label: `Agent Key: ${keyName}` });
    sendControlTo(s, buildKeycodeMsg(0, kc));
    await sleep(20);
    sendControlTo(s, buildKeycodeMsg(1, kc));
    return { ok: true, serial, display, transport: 'scrcpy', key: keyName };
  }

  if (kind === 'text') {
    const text = String(params.text || '');
    if (!text) throw new Error(t('文字不可為空'));
    broadcastToView(s, { type: 'action', source, kind: 'text', label: 'Agent Input' });
    if (!typeTextOnDevice(text, s)) throw new Error(t('文字輸入失敗：控制通道未連線或文字過長'));
    return { ok: true, serial, display, transport: 'scrcpy-clipboard', length: text.length };
  }

  if (kind === 'launch') {
    const pkg = String(params.package_name || '').trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(pkg)) throw new Error(t('無效的 package name'));
    broadcastToView(s, { type: 'action', source, kind: 'launch', label: `Agent Launch: ${pkg}` });
    if (s === bg) {
      const top = await launchOnBackground(pkg);
      return { ok: true, serial, display, package_name: pkg, foreground: top };
    }
    await execAdb(['-s', serial, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'], 8000).catch((err) => {
      throw /No activities found/.test(err.stdout) ? new Error(t('手機上沒有安裝 {0}', pkg)) : err;
    });
    return { ok: true, serial, display, package_name: pkg };
  }

  throw new Error(t('未知操作類型：{0}', kind));
}

// ============================================================================
// JSON-RPC Stdio Dispatcher
// ============================================================================
// ============================================================================
// Following plug / unplug: `adb track-devices` reports every change in the device list.
// The phone-screen stream moves to the phone's preferred connection: USB when it is plugged in,
// Wi-Fi when the cable is pulled. The background display is not moved, since a new connection
// means a new virtual display and the apps in the old one are closed.
// ============================================================================
let deviceTracker = null;
let reconcileTimer = null;
let trackerStopped = false;

function startDeviceTracker() {
  if (deviceTracker || trackerStopped) return;
  const proc = spawn(ADB_BIN, ['track-devices'], { stdio: ['ignore', 'pipe', 'pipe'] });
  deviceTracker = proc;
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    // Each update is a 4-hex-digit length followed by the device list.
    while (buf.length >= 4) {
      const len = parseInt(buf.slice(0, 4), 16);
      if (Number.isNaN(len)) {
        buf = '';
        break;
      }
      if (buf.length < 4 + len) break;
      buf = buf.slice(4 + len);
      scheduleReconcile();
    }
  });
  proc.stderr.on('data', (d) => logErr(`adb track-devices: ${d.toString().trim()}`));
  proc.on('error', (err) => logErr(`adb track-devices failed: ${err.message}`));
  proc.on('exit', () => {
    if (deviceTracker === proc) deviceTracker = null;
    // The adb server restarted or went away; watch again once it is back.
    if (!trackerStopped) setTimeout(startDeviceTracker, 2000);
  });
}

function stopDeviceTracker() {
  trackerStopped = true;
  clearTimeout(reconcileTimer);
  if (deviceTracker) {
    try { deviceTracker.kill('SIGTERM'); } catch {}
    deviceTracker = null;
  }
}

// Several updates arrive together when a cable is pulled or adbd restarts.
function scheduleReconcile() {
  clearTimeout(reconcileTimer);
  reconcileTimer = setTimeout(() => {
    reconcileConnections().catch((err) => logErr(`following the connection failed: ${err.message}`));
  }, 800);
}

async function reconcileConnections() {
  const devices = await refreshDevicesAndBroadcast();
  if (!devices) return;
  // Multi-phone tiles follow their phone's preferred connection the same way.
  for (const tile of tiles.values()) {
    if (tile.starting || !watched(tile)) continue;
    const entry = devices.find((d) => d.id === tile.phoneId && d.state === 'device');
    if (entry && (!tile.running || tile.serial !== entry.serial)) {
      startSession(tile, entry.serial).catch((err) => logErr(`tile restart failed: ${err.message}`));
    }
  }
  if (engine.starting) {
    scheduleReconcile();
    return;
  }
  const phone = engine.running ? phoneIdOf(engine.serial) : engine.resumePhone;
  // Resuming a stream nobody watches would only keep the phone busy.
  if (!phone || (!engine.running && engine.clients.size === 0)) return;
  const entry = devices.find((d) => d.id === phone && d.state === 'device');
  if (!entry || (engine.running && engine.serial === entry.serial)) return;
  const from = engine.running ? (devices.flatMap((d) => d.connections).find((c) => c.serial === engine.serial) || {}).transport : '';
  await startScrcpy(entry.serial);
  broadcastJson({ type: 'transport-switch', transport: entry.transport, from: from || '' });
}

function refreshDevicesAndBroadcast() {
  return listDevices()
    .then((devices) => {
      engine.devices = devices;
      broadcastStatus();
      return devices;
    })
    .catch((err) => logErr(`device refresh failed: ${err.message}`));
}

// Switches a USB phone to Wi-Fi. adbd restarts on the phone, which ends any stream running
// over USB; a stream that was showing this phone continues over the new Wi-Fi connection.
async function switchUsbToWifi(serial) {
  const { device } = await resolveSerial(serial);
  const usbSerial = device.transport === 'usb' ? device.serial : device.usbSerial;
  if (!usbSerial) throw new Error(t('這支手機目前沒有用 USB 連著'));
  // The stream over USB ends while adbd restarts and resumes on its own afterwards (USB while
  // the cable stays in, Wi-Fi once it is pulled).
  const address = await wireless.usbToWifi(usbSerial);
  await refreshDevicesAndBroadcast();
  return { serial: address, usbSerial };
}

async function wifiConnect(params) {
  if (params.address && params.pairing_code) {
    const serial = await wireless.pair(params.address, params.pairing_code);
    await refreshDevicesAndBroadcast();
    return { serial, method: 'pairing-code' };
  }
  if (params.address) {
    const serial = await wireless.connect(params.address);
    await refreshDevicesAndBroadcast();
    return { serial, method: 'address' };
  }
  return { ...(await switchUsbToWifi(params.serial)), method: 'usb-to-wifi' };
}

// Disconnects every Wi-Fi connection of the phone behind this address.
async function wifiDisconnect(address) {
  const all = await listAllDevices();
  const target = all.find((d) => d.serial === address);
  const serials = target && target.hwSerial
    ? all.filter((d) => d.transport === 'wifi' && d.hwSerial === target.hwSerial).map((d) => d.serial)
    : [address];
  for (const serial of serials) {
    if (engine.serial === serial && engine.running) stopScrcpy('disconnected');
    if (bg.serial === serial && bg.running) stopSession(bg, 'disconnected');
    await wireless.disconnect(serial);
  }
  await refreshDevicesAndBroadcast();
  return { disconnected: serials };
}

function wifiStateMessage() {
  return { type: 'wifi-state', recent: wireless.recent() };
}

// Read-only requests (screenshot, UI elements) follow the same default as actions but never
// open a background display on their own.
function readSessionFor(params) {
  let display = params.display;
  if (display !== 'main' && display !== 'background') {
    display = bg.running && (!params.serial || samePhone(params.serial, bg.serial)) ? 'background' : 'main';
  }
  if (display === 'background') {
    if (!bg.running || (params.serial && !samePhone(bg.serial, params.serial))) {
      throw new Error(t('背景畫面沒有開啟，請先呼叫 open_background'));
    }
    return bg;
  }
  return engine;
}

function showBackgroundInViewers() {
  engine.defaultView = 'background';
  for (const c of engine.clients) {
    if (c.view !== 'background') setClientView(c, 'background');
  }
}

async function handleRequest(request) {
  const { method, params = {} } = request;
  if (typeof params.locale === 'string') setLocale(params.locale);
  switch (method) {
    case 'android/devices': {
      const devices = await listDevices();
      engine.devices = devices;
      return { devices, activeSerial: engine.serial, streaming: engine.running };
    }
    case 'android/start': {
      await ensureHttpServer();
      const info = await startScrcpy(params.serial);
      if (params.display === 'background') {
        if (!bg.running) throw new Error(t('背景畫面沒有開啟，請先呼叫 open_background'));
        showBackgroundInViewers();
      }
      return { ...info, viewerUrl: getViewerUrl(), background: backgroundInfo() };
    }
    case 'android/viewer_url': {
      await ensureHttpServer();
      const showsBackground = engine.defaultView === 'background' && bg.running;
      let error = '';
      if (!engine.running && !showsBackground) {
        // The sidebar still opens without a phone, so a phone can be paired over Wi-Fi from it.
        try {
          await startScrcpy(params.serial);
        } catch (err) {
          error = err.message;
        }
      }
      return {
        error,
        viewerUrl: getViewerUrl(),
        serial: engine.serial,
        model: engine.model,
        screen: engine.physScreen,
        video: engine.videoSize
      };
    }
    case 'android/hold': {
      // Keep on-demand worker alive while any viewer WebSocket or stream is active (cindy-simulator pattern)
      const busy = () => engine.running || bg.running || engine.clients.size > 0 || Boolean(recording);
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline && busy()) {
        await sleep(2000);
      }
      return { running: busy() };
    }
    case 'android/stop':
      stopScrcpy('user-stop');
      return { ok: true, streaming: false, background: backgroundInfo() };
    case 'android/input':
      return await handleInput(params);
    case 'android/snapshot': {
      const s = readSessionFor(params);
      if (s === bg) {
        const sfId = await findSurfaceFlingerDisplayId(bg.serial, bg.vdName);
        const [buf, app] = await Promise.all([
          captureSnapshotJpeg(bg.serial, 420, sfId),
          getTopAppOnDisplay(bg.serial, bg.displayId)
        ]);
        return {
          serial: bg.serial,
          model: bg.model,
          display: 'background',
          screen: bg.physScreen,
          currentApp: app,
          mime: 'image/jpeg',
          b64: buf.toString('base64')
        };
      }
      const { device } = await resolveSerial(params.serial || engine.serial);
      const screen = device.screen || (await getScreenSize(device.serial));
      const [buf, app] = await Promise.all([
        captureSnapshotJpeg(device.serial, 420),
        getCurrentApp(device.serial)
      ]);
      return {
        serial: device.serial,
        model: device.model,
        display: 'main',
        screen,
        currentApp: app,
        mime: 'image/jpeg',
        b64: buf.toString('base64')
      };
    }
    case 'android/ui_elements': {
      const s = readSessionFor(params);
      if (s === bg) return await getUiElements(bg, bg.serial, bg.displayId);
      const { device } = await resolveSerial(params.serial || engine.serial);
      return await getUiElements(engine, device.serial, 0);
    }
    case 'android/background_start': {
      await ensureHttpServer();
      const info = await startBackground(params.serial);
      let foreground = null;
      if (params.package_name) {
        const pkg = String(params.package_name).trim();
        if (!/^[a-zA-Z0-9._-]+$/.test(pkg)) throw new Error(t('無效的 package name'));
        foreground = await launchOnBackground(pkg);
      }
      showBackgroundInViewers();
      return { ...info, foreground, viewerUrl: getViewerUrl() };
    }
    case 'android/background_stop': {
      const wasRunning = bg.running;
      stopSession(bg, 'user-stop');
      return { ok: true, closed: wasRunning };
    }
    case 'android/show_wifi': {
      await ensureHttpServer();
      if (engine.clients.size > 0) broadcastJson({ type: 'open-wifi-sheet' });
      else engine.openWifiOnConnect = true;
      return {
        viewerUrl: getViewerUrl(),
        note: process.platform !== 'darwin'
          ? t('側邊欄已顯示無線連線面板。這台電腦不能顯示 QR 碼：請使用者在手機打開「開發者選項 → 無線調試 → 使用配對碼配對裝置」，把畫面上的 IP、埠號和配對碼填進面板；配對完成後用 list_devices 確認。')
          : t('側邊欄已顯示無線連線面板。請使用者在手機打開「開發者選項 → 無線調試 → 使用二維碼配對裝置」掃描 QR 碼；配對完成後用 list_devices 確認。')
      };
    }
    case 'android/wifi_connect':
      return await wifiConnect(params);
    case 'android/wifi_disconnect':
      return await wifiDisconnect(String(params.address || ''));
    case 'android/screen_power':
      return await setScreenPower(params.on !== false, params.serial);
    case 'android/record': {
      if (params.action === 'stop') return await stopRecording('agent');
      const s = await resolveActionSession(params);
      const started = await startRecording(s);
      return { ...started, note: t('錄影中。完成後呼叫 record_screen（action: stop），檔案會存到 {0}。', started.file) };
    }
    case 'android/push_file': {
      const local = String(params.path || '');
      if (!path.isAbsolute(local)) throw new Error(t('請提供電腦上檔案的完整路徑'));
      const stat = await fs.promises.stat(local).catch(() => null);
      if (!stat || !stat.isFile()) throw new Error(t('找不到檔案：{0}', local));
      const { device } = await resolveSerial(params.serial);
      return { serial: device.serial, ...(await transfer.send(device.serial, local, path.basename(local))) };
    }
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    sendJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  handleRequest(request)
    .then((result) => {
      if (request.id !== undefined) sendJson({ jsonrpc: '2.0', id: request.id, result });
    })
    .catch((err) => {
      if (request.id !== undefined) {
        sendJson({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: err.code || -32000, message: err.message || String(err) }
        });
      }
    });
});

let exiting = false;

async function cleanupAndExit() {
  if (exiting) return;
  exiting = true;
  // An unfinished MP4 cannot be played; finish the recording before the streams go away.
  if (recording) await Promise.race([stopRecording('shutdown').catch(() => {}), sleep(4000)]);
  stopDeviceTracker();
  stopAudio();
  for (const tile of tiles.values()) stopSession(tile, 'shutdown');
  stopSession(bg, 'shutdown');
  stopScrcpy('shutdown');
  if (engine.httpServer) {
    try { engine.httpServer.close(); } catch {}
  }
  process.exit(0);
}

rl.on('close', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
process.on('SIGINT', cleanupAndExit);
