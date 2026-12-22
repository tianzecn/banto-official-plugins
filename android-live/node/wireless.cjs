'use strict';

// Wireless adb connections:
// - a USB phone switches to Wi-Fi with `adb tcpip` (any Android version; same approach as
//   `scrcpy --tcpip`). adbd restarts in TCP mode, so USB sessions drop for a moment.
// - Android 11+ wireless debugging pairing, by QR code (same payload as Android Studio) or by
//   the six-digit pairing code. adb finds the phone through its built-in mDNS discovery.
// - direct connect / disconnect by address, with a short list of recent addresses.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { execFile } = require('node:child_process');
const { t } = require('../i18n.js');

const TCPIP_PORT = 5555;
const QR_TIMEOUT_MS = 3 * 60 * 1000;
const HISTORY_MAX = 8;
const PAIRING_SERVICE = '_adb-tls-pairing._tcp';
const CONNECT_SERVICE = '_adb-tls-connect._tcp';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// "192.168.1.5", "192.168.1.5:41234" or a host name; a missing port means the tcpip port.
function normalizeAddress(address) {
  const value = String(address || '').trim();
  const m = value.match(/^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/);
  if (!m || (m[2] && Number(m[2]) > 65535)) {
    throw new Error(t('位址格式不正確：「{0}」，請輸入像 192.168.1.20:5555 這樣的 IP 和埠號', value));
  }
  return `${m[1]}:${m[2] || TCPIP_PORT}`;
}

function parseMdnsServices(stdout) {
  const services = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length === 3 && parts[1].startsWith('_adb')) {
      services.push({ name: parts[0], type: parts[1].replace(/\.$/, ''), address: parts[2] });
    }
  }
  return services;
}

function hostOf(address) {
  return address.slice(0, address.lastIndexOf(':'));
}

function tcpReachable(address, timeoutMs = 2500) {
  const port = Number(address.slice(address.lastIndexOf(':') + 1));
  return new Promise((resolve) => {
    const sock = net.connect({ host: hostOf(address), port });
    const done = (ok) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

// onAdbRestart is called after the adb server was restarted, which ends every running stream.
function createWireless({ execAdb, logErr, dataDir, emit, onAdbRestart = () => {} }) {
  const historyFile = path.join(dataDir, 'wifi-devices.json');
  let history = null; // [{ address, label, at }], newest first
  let qr = null; // active QR pairing session

  function loadHistory() {
    if (history) return history;
    try {
      const data = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      history = Array.isArray(data) ? data.filter((h) => h && typeof h.address === 'string') : [];
    } catch (err) {
      if (err.code !== 'ENOENT') logErr(`cannot read ${historyFile}: ${err.message}`);
      history = [];
    }
    return history;
  }

  async function saveHistory(next) {
    await fs.promises.mkdir(dataDir, { recursive: true });
    const tmp = `${historyFile}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(next, null, 2) + '\n');
    await fs.promises.rename(tmp, historyFile);
    history = next;
  }

  // Only plain IP:port addresses are worth remembering; mDNS serials change every time
  // wireless debugging is turned on and adb reconnects those by itself.
  async function remember(address, label) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(address)) return;
    const rest = loadHistory().filter((h) => h.address !== address);
    await saveHistory([{ address, label: label || '', at: Date.now() }, ...rest].slice(0, HISTORY_MAX));
  }

  async function mdnsServices() {
    const { stdout } = await execAdb(['mdns', 'services'], 5000);
    return parseMdnsServices(stdout);
  }

  async function adbDeviceState(serial) {
    const { stdout } = await execAdb(['devices'], 5000);
    for (const line of stdout.split(/\r?\n/).slice(1)) {
      const [s, state] = line.trim().split(/\s+/);
      if (s === serial) return state;
    }
    return null;
  }

  // A phone that has never trusted this computer asks for permission on its screen first.
  async function waitUntilReady(serial, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    let state = null;
    while (Date.now() < deadline) {
      state = await adbDeviceState(serial);
      if (state === 'device') return;
      await sleep(700);
    }
    if (state === 'unauthorized') {
      throw Object.assign(new Error(t('手機還沒允許這台電腦除錯：請在手機上點「允許」，再連線一次')), { unauthorized: true });
    }
    throw new Error(t('連線到 {0} 後，手機沒有回應（狀態：{1}）', serial, state || t('不在裝置清單中')));
  }

  async function adbConnect(addr) {
    const { stdout, stderr } = await execAdb(['connect', addr], 12000);
    return `${stdout}${stderr}`.trim();
  }

  async function connect(address) {
    const addr = normalizeAddress(address);
    // adb connect waits for the full TCP timeout on an unreachable address; checking first
    // fails fast with a clearer message.
    if (!(await tcpReachable(addr, 4000))) {
      throw new Error(t('連不到 {0}：請確認手機和這台電腦連在同一個 Wi-Fi，而且手機的無線調試已開啟（或先用 USB 改用 Wi-Fi）', addr));
    }
    let output = await adbConnect(addr);
    // A long-running adb server can lose access to the local network (seen after the Mac's
    // network changed) and then reports "No route to host" for phones that are reachable.
    // If this process can reach the phone, a fresh adb server can too.
    if (/No route to host/i.test(output) && (await tcpReachable(addr))) {
      logErr(`adb server cannot reach ${addr} but the network can; restarting the adb server`);
      await execAdb(['kill-server'], 8000).catch(() => {});
      await execAdb(['start-server'], 15000);
      onAdbRestart();
      output = await adbConnect(addr);
    }
    // adb connect exits 0 even when it fails; only these phrases mean success.
    if (!/connected to|already connected/i.test(output)) {
      throw new Error(t('無法連線到 {0}：{1}。請確認手機和電腦在同一個 Wi-Fi', addr, output || t('沒有回應')));
    }
    await waitUntilReady(addr);
    await remember(addr);
    return addr;
  }

  async function disconnect(address) {
    const addr = String(address || '').includes('._adb-tls-connect.') ? String(address) : normalizeAddress(address);
    // The address stays in the recent list so it can be reconnected with one click.
    const { stdout, stderr } = await execAdb(['disconnect', addr], 8000);
    return { address: addr, output: `${stdout}${stderr}`.trim() };
  }

  async function getWifiIp(serial) {
    const { stdout } = await execAdb(['-s', serial, 'shell', 'ip -o -f inet addr show'], 5000);
    const addrs = [];
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)\//);
      if (m && m[1] !== 'lo') addrs.push({ iface: m[1], ip: m[2] });
    }
    const wifi = addrs.find((a) => /^wlan/.test(a.iface));
    if (!wifi) throw new Error(t('手機目前沒有連上 Wi-Fi，請先讓手機連到和這台電腦相同的 Wi-Fi'));
    return wifi.ip;
  }

  async function usbToWifi(serial) {
    const ip = await getWifiIp(serial);
    const addr = `${ip}:${TCPIP_PORT}`;
    await execAdb(['-s', serial, 'tcpip', String(TCPIP_PORT)], 10000);
    // adbd restarts in TCP mode; give it a moment before the first connect attempt.
    let lastError = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await sleep(attempt === 0 ? 1500 : 1000);
      try {
        return await connect(addr);
      } catch (err) {
        lastError = err;
        if (err.unauthorized) throw err;
      }
    }
    throw lastError;
  }

  // After pairing, adb usually connects by itself through mDNS; the serial is then
  // "<guid>._adb-tls-connect._tcp". Otherwise connect to the address mDNS reports.
  async function connectAfterPairing(host, guid) {
    // Give adb's own mDNS auto-connect a few seconds first; connecting by address at the same
    // time would leave the phone listed twice over the same wireless debugging connection.
    if (guid) {
      const auto = `${guid}.${CONNECT_SERVICE}`;
      const autoDeadline = Date.now() + 6000;
      while (Date.now() < autoDeadline) {
        if ((await adbDeviceState(auto)) === 'device') return auto;
        await sleep(500);
      }
    }
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const services = await mdnsServices().catch(() => []);
      const svc = services.find((s) => s.type === CONNECT_SERVICE && (guid ? s.name === guid : hostOf(s.address) === host));
      if (svc) {
        const { stdout } = await execAdb(['connect', svc.address], 12000);
        if (/connected to|already connected/i.test(stdout)) {
          await waitUntilReady(svc.address);
          return svc.address;
        }
      }
      await sleep(1000);
    }
    throw new Error(t('配對成功，但找不到手機的連線位址：請輸入手機「無線調試」頁面上的「IP 地址和埠」直接連線'));
  }

  async function pair(address, code) {
    const addr = String(address || '').trim();
    if (!/^[a-zA-Z0-9.-]+:\d{1,5}$/.test(addr)) {
      throw new Error(t('配對位址要含埠號，例如 192.168.1.20:37099（在手機「使用配對碼配對裝置」的畫面上）'));
    }
    const pin = String(code || '').trim();
    if (!/^\S{4,64}$/.test(pin)) throw new Error(t('配對碼格式不正確'));
    const { stdout, stderr } = await execAdb(['pair', addr, pin], 20000);
    const output = `${stdout}${stderr}`.trim();
    if (!/Successfully paired/i.test(output)) {
      throw new Error(t('配對失敗：{0}。配對碼只在手機畫面開著時有效，請重新產生一次', output || t('沒有回應')));
    }
    const guid = (output.match(/guid=([^\]\s]+)/) || [])[1] || '';
    return connectAfterPairing(hostOf(addr), guid);
  }

  function renderQrPng(text) {
    if (process.platform !== 'darwin') {
      return Promise.reject(new Error(t('掃碼配對目前只支援 macOS，請改用配對碼')));
    }
    const script = path.join(__dirname, 'mac-qr.js');
    return new Promise((resolve, reject) => {
      execFile('/usr/bin/osascript', ['-l', 'JavaScript', script, text], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          const b64 = String(stdout || '').trim();
          if (err || !b64) reject(new Error(t('無法產生 QR 碼：{0}', err ? err.message : t('沒有輸出'))));
          else resolve(b64);
        });
    });
  }

  function cancelQr() {
    if (qr) qr.cancelled = true;
    qr = null;
  }

  async function watchQr(session) {
    while (!session.cancelled && Date.now() < session.deadline) {
      const services = await mdnsServices().catch((err) => {
        logErr(`adb mdns services failed: ${err.message}`);
        return [];
      });
      const svc = services.find((s) => s.type === PAIRING_SERVICE && s.name === session.name);
      if (svc) {
        if (session.cancelled) return;
        emit({ type: 'wifi-qr', state: 'pairing', message: t('手機已掃碼，正在配對…') });
        try {
          const { stdout, stderr } = await execAdb(['pair', svc.address, session.password], 20000);
          const output = `${stdout}${stderr}`.trim();
          if (!/Successfully paired/i.test(output)) throw new Error(t('配對失敗：{0}', output || t('沒有回應')));
          emit({ type: 'wifi-qr', state: 'connecting', message: t('配對成功，正在連線…') });
          const guid = (output.match(/guid=([^\]\s]+)/) || [])[1] || '';
          const serial = await connectAfterPairing(hostOf(svc.address), guid);
          emit({ type: 'wifi-qr', state: 'done', serial, message: t('已用 Wi-Fi 連上手機') });
        } catch (err) {
          emit({ type: 'wifi-qr', state: 'failed', message: err.message });
        }
        if (qr === session) qr = null;
        return;
      }
      await sleep(1000);
    }
    if (!session.cancelled) {
      emit({ type: 'wifi-qr', state: 'expired', message: t('QR 碼已過期，請重新產生') });
      if (qr === session) qr = null;
    }
  }

  // Starts a QR pairing session. The phone scans the code in Wireless debugging and then
  // advertises a pairing service named after it, which is how the phone is found.
  async function startQr() {
    cancelQr();
    const name = `AndroidLive-${crypto.randomBytes(3).toString('hex')}`;
    // Hex keeps the password clear of the ';' and ':' the QR payload format uses.
    const password = crypto.randomBytes(5).toString('hex');
    const image = await renderQrPng(`WIFI:T:ADB;S:${name};P:${password};;`);
    const session = { name, password, cancelled: false, deadline: Date.now() + QR_TIMEOUT_MS };
    qr = session;
    emit({ type: 'wifi-qr', state: 'waiting', message: t('等待手機掃碼…') });
    watchQr(session).catch((err) => logErr(`QR pairing failed: ${err.message}`));
    return { image: `data:image/png;base64,${image}`, expiresInMs: QR_TIMEOUT_MS };
  }

  return {
    connect,
    disconnect,
    usbToWifi,
    pair,
    startQr,
    cancelQr,
    recent: () => loadHistory().slice()
  };
}

module.exports = { createWireless };
