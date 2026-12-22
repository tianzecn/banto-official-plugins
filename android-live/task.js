'use strict';

(function () {
  const { t, setLocale, localizeDocument } = window.AndroidLiveI18n;
  const channel = new BroadcastChannel('android-live-v2');
  const loading = document.getElementById('loading');
  const loadingTitle = document.getElementById('loadingTitle');
  const loadingSub = document.getElementById('loadingSub');
  const retryBtn = document.getElementById('retryBtn');
  const screenEl = document.getElementById('screen');

  let currentUrl = '';
  const pendingRpc = new Map();

  function nextId() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function rpc(action, params, timeoutMs = 25000) {
    try { await fetch('/wake'); } catch {}
    const id = nextId();
    return new Promise((resolve, reject) => {
      const send = () => {
        const p = pendingRpc.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        p.timer = setTimeout(expire, timeoutMs);
        channel.postMessage({ type: 'request', id, action, ...(params || {}) });
      };
      const probe = () => channel.postMessage({ type: 'ping', id });
      const retry = setInterval(probe, 350);
      const expire = () => {
        clearInterval(retry);
        pendingRpc.delete(id);
        reject(new Error(t('連接背景服務超時')));
      };
      const timer = setTimeout(expire, 12000);
      pendingRpc.set(id, { resolve, reject, timer, retry, send });
      probe();
    });
  }

  function mountUrl(url) {
    if (!url) return;
    if (url !== currentUrl) {
      currentUrl = url;
      screenEl.src = url;
    }
    loading.classList.add('hidden');
    screenEl.classList.remove('hidden');
  }

  channel.onmessage = (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready' && msg.id) {
      const p = pendingRpc.get(msg.id);
      if (!p || !p.send) return;
      clearInterval(p.retry);
      const send = p.send;
      p.send = null;
      send();
      return;
    }
    if (msg.type === 'response' && msg.id) {
      const p = pendingRpc.get(msg.id);
      if (!p) return;
      pendingRpc.delete(msg.id);
      clearTimeout(p.timer);
      clearInterval(p.retry);
      if (msg.ok === false) p.reject(new Error(msg.message || t('啟動失敗')));
      else p.resolve(msg.result);
      return;
    }
    if (msg.type === 'viewer' && msg.viewerUrl) {
      mountUrl(msg.viewerUrl);
      return;
    }
    // The host switched language; load this page and the viewer again in the new one.
    if (msg.type === 'locale') location.reload();
  };

  async function connect() {
    retryBtn.classList.add('hidden');
    loadingTitle.textContent = t('正在啟動 60fps 硬體串流…');
    loadingSub.textContent = t('正在連接本機 scrcpy 引擎');
    try {
      const res = await rpc('viewer_url', {});
      if (res && res.viewerUrl) {
        mountUrl(res.viewerUrl);
      } else {
        throw new Error(t('未取得串流位址'));
      }
    } catch (err) {
      loadingTitle.textContent = t('無法啟動即時串流');
      loadingSub.textContent = err && err.message ? err.message : String(err);
      retryBtn.classList.remove('hidden');
    }
  }

  // The host is the only source of the language; uiLocale is missing on older hosts.
  async function hostLocale() {
    try {
      const { context } = await (await fetch('/app-context')).json();
      return context.uiLocale || context.locale;
    } catch {
      return 'en';
    }
  }

  async function boot() {
    setLocale(await hostLocale());
    localizeDocument(document);
    await connect();
  }

  retryBtn.addEventListener('click', () => { void connect(); });
  void boot();
})();
