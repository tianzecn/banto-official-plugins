'use strict';

(function () {
  const { t, setLocale, localizeDocument } = window.AndroidLiveI18n;
  const params = new URLSearchParams(location.search);
  const lang = params.get('lang') || '';
  setLocale(lang);
  localizeDocument(document);
  const token = params.get('token') || '';
  // A tile of the multi-phone view: this page shows only that phone.
  const tileSerial = params.get('tile') || '';
  const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProto}//${location.host}/ws?token=${encodeURIComponent(token)}`
    + (tileSerial ? `&tile=${encodeURIComponent(tileSerial)}` : '');
  if (tileSerial) document.body.classList.add('tile-mode');

  const liveDot = document.getElementById('liveDot');
  const deviceSelect = document.getElementById('deviceSelect');
  const fpsBadge = document.getElementById('fpsBadge');
  const rotateBtn = document.getElementById('rotateBtn');
  const resetBtn = document.getElementById('resetBtn');
  const stage = document.getElementById('stage');
  const phoneFrame = document.getElementById('phoneFrame');
  const screenWrap = document.getElementById('screenWrap');
  const videoCanvas = document.getElementById('videoCanvas');
  const overlayCanvas = document.getElementById('overlayCanvas');
  const placeholder = document.getElementById('placeholder');
  const placeholderTitle = document.getElementById('placeholderTitle');
  const placeholderSub = document.getElementById('placeholderSub');
  const toastEl = document.getElementById('toast');
  const imeInput = document.getElementById('imeInput');
  const clipPushRow = document.getElementById('clipPushRow');
  const clipPushToggle = document.getElementById('clipPushToggle');
  const renameBtn = document.getElementById('renameBtn');
  const renameInput = document.getElementById('renameInput');
  const simBtn = document.getElementById('simBtn');
  const simSheet = document.getElementById('simSheet');
  const simSheetTitle = document.getElementById('simSheetTitle');
  const simCloseBtn = document.getElementById('simCloseBtn');
  const simList = document.getElementById('simList');
  const simStatus = document.getElementById('simStatus');
  const shotBtn = document.getElementById('shotBtn');
  const shotMenuBtn = document.getElementById('shotMenuBtn');
  const shotMenu = document.getElementById('shotMenu');
  const viewBar = document.getElementById('viewBar');
  const viewButtons = Array.from(viewBar.querySelectorAll('[data-view]'));
  const closeBgBtn = document.getElementById('closeBgBtn');
  const screenPowerBtn = document.getElementById('screenPowerBtn');
  const placeholderWifiBtn = document.getElementById('placeholderWifiBtn');
  const wifiSheet = document.getElementById('wifiSheet');
  const wifiCloseBtn = document.getElementById('wifiCloseBtn');
  const wifiUsbSection = document.getElementById('wifiUsbSection');
  const wifiUsbList = document.getElementById('wifiUsbList');
  const wifiQr = document.getElementById('wifiQr');
  const wifiQrStatus = document.getElementById('wifiQrStatus');
  const wifiQrRetry = document.getElementById('wifiQrRetry');
  const pairAddr = document.getElementById('pairAddr');
  const pairCode = document.getElementById('pairCode');
  const pairBtn = document.getElementById('pairBtn');
  const connectAddr = document.getElementById('connectAddr');
  const connectBtn = document.getElementById('connectBtn');
  const wifiConnectedSection = document.getElementById('wifiConnectedSection');
  const wifiConnectedList = document.getElementById('wifiConnectedList');
  const wifiRecentSection = document.getElementById('wifiRecentSection');
  const wifiRecentList = document.getElementById('wifiRecentList');
  const WIFI_OPTION = '__wifi__';
  const gridBtn = document.getElementById('gridBtn');
  const gridTitle = document.getElementById('gridTitle');
  const gridView = document.getElementById('gridView');
  const gridTiles = document.getElementById('gridTiles');
  const gridHint = document.getElementById('gridHint');
  const syncToggle = document.getElementById('syncToggle');
  const audioBtn = document.getElementById('audioBtn');
  const recordBtn = document.getElementById('recordBtn');
  const recBadge = document.getElementById('recBadge');
  const dropHint = document.getElementById('dropHint');
  const GRID_KEY = 'androidLive.gridView';
  const GRID_MAX = 6;

  const vctx = videoCanvas.getContext('2d', { alpha: false, desynchronized: true });
  const octx = overlayCanvas.getContext('2d');

  let ws = null;
  let videoW = 484;
  let videoH = 1080;
  let currentSerial = '';

  let decoder = null;
  let spsPps = null;
  let waitingForKey = true;
  let configuredCodec = '';
  let hwAccelMode = 'prefer-hardware';

  let decodedFrames = 0;
  let fpsTimerStart = performance.now();
  let currentFps = 0;
  let hasDrawnFrame = false;

  let activePointer = null;
  let lastMoveSentAt = 0;
  let ripples = [];
  let toastTimer = null;
  let knownDevices = []; // last device list from the worker (serial, label, name, alias, model)
  let currentView = 'main'; // 'main' = the phone screen, 'background' = the agent's virtual display
  let screenOff = false;

  function showToast(text, kind) {
    toastEl.textContent = text;
    toastEl.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    // Longer messages (saved file names, errors) stay up long enough to read.
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), text.length > 18 ? 3200 : 1400);
  }

  function layoutCanvas() {
    const rect = stage.getBoundingClientRect();
    const margin = tileSerial ? 14 : 34;
    const availW = Math.max(60, rect.width - margin);
    const availH = Math.max(100, rect.height - margin);
    const aspect = videoW / Math.max(1, videoH);
    let cssW = availW;
    let cssH = cssW / aspect;
    if (cssH > availH) {
      cssH = availH;
      cssW = cssH * aspect;
    }
    cssW = Math.floor(cssW);
    cssH = Math.floor(cssH);
    videoCanvas.style.width = cssW + 'px';
    videoCanvas.style.height = cssH + 'px';
    overlayCanvas.width = cssW;
    overlayCanvas.height = cssH;
  }

  new ResizeObserver(layoutCanvas).observe(stage);

  // Extract avc1.PPCCLL codec string from Annex-B SPS NAL unit
  function parseAvcCodecString(annexB) {
    for (let i = 0; i < annexB.length - 5; i += 1) {
      let scLen = 0;
      if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) scLen = 3;
      else if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 0 && annexB[i + 3] === 1) scLen = 4;
      if (scLen > 0) {
        const nalType = annexB[i + scLen] & 0x1f;
        if (nalType === 7 && i + scLen + 3 < annexB.length) {
          const p = annexB[i + scLen + 1].toString(16).padStart(2, '0');
          const c = annexB[i + scLen + 2].toString(16).padStart(2, '0');
          const l = annexB[i + scLen + 3].toString(16).padStart(2, '0');
          return `avc1.${p}${c}${l}`;
        }
      }
    }
    return 'avc1.640028';
  }

  function initDecoder(codecStr) {
    if (typeof VideoDecoder === 'undefined') {
      placeholderTitle.textContent = t('此瀏覽器不支援 WebCodecs');
      placeholderSub.textContent = t('無法啟用硬體 H.264 解碼');
      return;
    }
    if (decoder && decoder.state !== 'closed' && configuredCodec === codecStr) {
      return;
    }
    if (decoder && decoder.state !== 'closed') {
      try { decoder.close(); } catch {}
    }
    configuredCodec = codecStr;
    waitingForKey = true;

    decoder = new VideoDecoder({
      output(frame) {
        try {
          if (videoCanvas.width !== frame.displayWidth || videoCanvas.height !== frame.displayHeight) {
            videoCanvas.width = frame.displayWidth;
            videoCanvas.height = frame.displayHeight;
            videoW = frame.displayWidth;
            videoH = frame.displayHeight;
            layoutCanvas();
          }
          vctx.drawImage(frame, 0, 0);
          if (!hasDrawnFrame) {
            hasDrawnFrame = true;
            placeholder.classList.add('hidden');
            phoneFrame.classList.remove('hidden');
            layoutCanvas();
          }
          liveDot.classList.add('live');
          decodedFrames += 1;
          const now = performance.now();
          if (now - fpsTimerStart >= 1000) {
            currentFps = Math.round((decodedFrames * 1000) / (now - fpsTimerStart));
            decodedFrames = 0;
            fpsTimerStart = now;
            fpsBadge.textContent = currentFps > 0 ? `${currentFps} fps · H.264` : t('即時待命 · H.264');
          } else if (currentFps === 0) {
            fpsBadge.textContent = t('即時 · H.264');
          }
        } finally {
          frame.close();
        }
      },
      error(err) {
        if (hwAccelMode === 'prefer-hardware') {
          hwAccelMode = 'prefer-software';
        }
        waitingForKey = true;
        configuredCodec = '';
        if (!hasDrawnFrame) {
          placeholderTitle.textContent = t('正在切換解碼器重試…');
          placeholderSub.textContent = err && err.message ? err.message : String(err);
        }
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'reset-video' }));
        }
      }
    });

    decoder.configure({
      codec: codecStr,
      hardwareAcceleration: hwAccelMode,
      optimizeForLatency: true
    });
  }

  // The two displays are separate H.264 streams; switching needs a fresh decoder and keyframe.
  // The last picture stays on the canvas until the new stream's first frame replaces it.
  function resetDecoder() {
    if (decoder && decoder.state !== 'closed') {
      try { decoder.close(); } catch {}
    }
    decoder = null;
    spsPps = null;
    configuredCodec = '';
    waitingForKey = true;
  }

  function applyViewState(status) {
    if (status.view && status.view !== currentView) {
      currentView = status.view;
      resetDecoder();
    }
    if ('background' in status) {
      viewBar.classList.toggle('hidden', !status.background);
    }
    for (const btn of viewButtons) {
      const active = btn.getAttribute('data-view') === currentView;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    if (typeof status.screenOff === 'boolean') {
      screenOff = status.screenOff;
      screenPowerBtn.classList.toggle('active', screenOff);
      screenPowerBtn.setAttribute('aria-pressed', String(screenOff));
      const title = screenOff ? t('打開手機螢幕') : t('關閉手機螢幕（這裡照樣能看、能操作）');
      screenPowerBtn.title = title;
      screenPowerBtn.setAttribute('aria-label', title);
    }
  }

  function handleH264Packet(flags, ptsUs, payload) {
    const isConfig = (flags & 1) !== 0;
    const isKey = (flags & 2) !== 0;

    if (isConfig) {
      spsPps = new Uint8Array(payload);
      const codecStr = parseAvcCodecString(spsPps);
      initDecoder(codecStr);
      return;
    }

    if (!decoder || decoder.state !== 'configured') {
      if (spsPps) initDecoder(parseAvcCodecString(spsPps));
      else return;
    }

    if (waitingForKey) {
      if (!isKey) return;
      waitingForKey = false;
    }

    // Drop non-key frames if decoder queue builds up to keep latency ultra-low
    if (!isKey && decoder.decodeQueueSize > 3) {
      return;
    }

    let chunkData = payload;
    if (isKey && spsPps) {
      // Prepend Annex-B SPS+PPS before IDR keyframe
      const merged = new Uint8Array(spsPps.length + payload.length);
      merged.set(spsPps, 0);
      merged.set(payload, spsPps.length);
      chunkData = merged;
    }

    try {
      decoder.decode(new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: ptsUs,
        data: chunkData
      }));
    } catch {
      waitingForKey = true;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'reset-video' }));
      }
    }
  }

  function updateDevices(status) {
    if (status.serial) currentSerial = status.serial;
    if (Array.isArray(status.devices)) afterDevicesChange(status.devices);
    if (status.video && status.video.width && status.video.height) {
      videoW = status.video.width;
      videoH = status.video.height;
      layoutCanvas();
    }
    if (Array.isArray(status.devices) && status.devices.length > 0) {
      knownDevices = status.devices;
      deviceSelect.innerHTML = '';
      const labelCount = {};
      for (const d of status.devices) labelCount[d.label] = (labelCount[d.label] || 0) + 1;
      const connections = (d) => d.connections || [{ serial: d.serial, transport: d.transport }];
      for (const d of status.devices) {
        const opt = document.createElement('option');
        opt.value = d.serial;
        // Same-named phones get their serial so they can still be told apart.
        // One entry per phone; the suffix is the connection in use (USB or Wi-Fi).
        const current = connections(d).find((c) => c.serial === currentSerial);
        const transport = (current || d).transport;
        let label = d.label || d.serial;
        if (labelCount[d.label] > 1) label += ` (${d.serial})`;
        const number = primaryNumber(d);
        if (number) label += ` · ${menuNumber(number)}`;
        if (d.state === 'device' && transport === 'wifi') label += ' · Wi-Fi';
        else if (d.state === 'device' && transport === 'usb') label += ' · USB';
        opt.textContent = d.state !== 'device' ? `${label} [${d.state}]` : label;
        opt.title = `${d.model} · ${d.serial}`;
        if (connections(d).some((c) => c.serial === currentSerial)) opt.selected = true;
        deviceSelect.appendChild(opt);
      }
      appendWifiOption();
    } else if (status.serial) {
      deviceSelect.innerHTML = '';
      const opt = document.createElement('option');
      opt.value = status.serial;
      opt.textContent = `${status.model || status.serial} (${status.serial})`;
      deviceSelect.appendChild(opt);
      appendWifiOption();
    } else if (Array.isArray(status.devices)) {
      // No phone at all: the list only offers wireless pairing.
      knownDevices = [];
      deviceSelect.innerHTML = '';
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = t('沒有連線的手機');
      deviceSelect.appendChild(opt);
      appendWifiOption();
    }
    if (!wifiSheet.classList.contains('hidden')) renderWifiDevices();
    if (!simSheet.classList.contains('hidden')) renderSimSheet();
    liveDot.classList.toggle('live', Boolean(status.streaming));
  }

  // --- Binary zero-latency touch & scroll ---
  const touchPacket = new Uint8Array(7);
  const touchView = new DataView(touchPacket.buffer);

  function sendTouch(action, pointerId, vx, vy) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    touchPacket[0] = 0x10;
    touchPacket[1] = action; // 0=DOWN, 1=UP, 2=MOVE
    touchPacket[2] = pointerId & 0xff;
    touchView.setUint16(3, Math.max(0, Math.min(videoW - 1, vx)), false);
    touchView.setUint16(5, Math.max(0, Math.min(videoH - 1, vy)), false);
    ws.send(touchPacket);
  }

  const scrollPacket = new Uint8Array(9);
  const scrollView = new DataView(scrollPacket.buffer);

  function sendScroll(vx, vy, hScroll, vScroll) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    scrollPacket[0] = 0x11;
    scrollView.setUint16(1, Math.max(0, Math.min(videoW - 1, vx)), false);
    scrollView.setUint16(3, Math.max(0, Math.min(videoH - 1, vy)), false);
    scrollView.setInt16(5, Math.max(-1600, Math.min(1600, Math.round(hScroll * 100))), false);
    scrollView.setInt16(7, Math.max(-1600, Math.min(1600, Math.round(vScroll * 100))), false);
    ws.send(scrollPacket);
  }

  function toVideoCoords(clientX, clientY) {
    const rect = videoCanvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return {
      vx: Math.round(nx * videoW),
      vy: Math.round(ny * videoH),
      nx,
      ny
    };
  }

  screenWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // Keep keyboard focus on imeInput; the default action would move it to screenWrap.
    e.preventDefault();
    imeInput.focus({ preventScroll: true });
    screenWrap.setPointerCapture(e.pointerId);
    const pt = toVideoCoords(e.clientX, e.clientY);
    activePointer = { id: e.pointerId, nx: pt.nx, ny: pt.ny };
    lastMoveSentAt = performance.now();
    sendTouch(0, 1, pt.vx, pt.vy);
    ripples.push({ kind: 'tap', x: pt.nx, y: pt.ny, color: '#3b82f6', start: performance.now(), dur: 350 });
  });

  screenWrap.addEventListener('pointermove', (e) => {
    if (!activePointer || e.pointerId !== activePointer.id) return;
    const now = performance.now();
    if (now - lastMoveSentAt < 8) return; // up to 120Hz real-time drag!
    lastMoveSentAt = now;
    const pt = toVideoCoords(e.clientX, e.clientY);
    activePointer.nx = pt.nx;
    activePointer.ny = pt.ny;
    sendTouch(2, 1, pt.vx, pt.vy);
  });

  function finishPointer(e) {
    if (!activePointer || e.pointerId !== activePointer.id) return;
    const pt = toVideoCoords(e.clientX, e.clientY);
    sendTouch(1, 1, pt.vx, pt.vy);
    activePointer = null;
  }

  screenWrap.addEventListener('pointerup', finishPointer);
  screenWrap.addEventListener('pointercancel', finishPointer);

  screenWrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pt = toVideoCoords(e.clientX, e.clientY);
    const h = Math.max(-4, Math.min(4, -e.deltaX / 80));
    const v = Math.max(-4, Math.min(4, -e.deltaY / 80));
    sendScroll(pt.vx, pt.vy, h, v);
  }, { passive: false });

  // Cmd/Ctrl + C / X / V act on the phone: copy or cut the phone selection (synced to the
  // computer clipboard), or paste the computer clipboard into the focused phone field.
  const CLIPBOARD_SHORTCUTS = { c: 'copy', x: 'cut', v: 'paste' };

  // Keyboard input goes through imeInput, a real text field, so that input methods can compose
  // (pinyin, zhuyin, kana...). Committed text is sent to the phone; keys pressed while composing
  // belong to the input method and are not forwarded.
  screenWrap.addEventListener('focus', () => imeInput.focus({ preventScroll: true }));

  function flushImeText() {
    const text = imeInput.value;
    imeInput.value = '';
    if (text && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'text', text }));
    }
  }

  imeInput.addEventListener('compositionstart', () => imeInput.classList.add('composing'));
  imeInput.addEventListener('compositionend', () => {
    imeInput.classList.remove('composing');
    flushImeText();
  });
  imeInput.addEventListener('input', (e) => {
    if (!e.isComposing) flushImeText();
  });
  imeInput.addEventListener('blur', () => {
    imeInput.classList.remove('composing');
    imeInput.value = '';
  });

  // Direct keyboard shortcuts when canvas focused
  screenWrap.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      ws.send(JSON.stringify({ type: 'key', key: 'BACK' }));
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      ws.send(JSON.stringify({ type: 'key', key: 'DEL' }));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      ws.send(JSON.stringify({ type: 'key', key: 'ENTER' }));
    } else if ((e.metaKey || e.ctrlKey) && !e.altKey && CLIPBOARD_SHORTCUTS[e.key.toLowerCase()]) {
      e.preventDefault();
      ws.send(JSON.stringify({ type: CLIPBOARD_SHORTCUTS[e.key.toLowerCase()] }));
    }
    // Printable keys are left to imeInput and arrive through its input/compositionend events.
  });

  clipPushToggle.addEventListener('change', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      clipPushToggle.checked = !clipPushToggle.checked;
      return;
    }
    ws.send(JSON.stringify({ type: 'clipboard-push', enabled: clipPushToggle.checked }));
  });

  document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'key', key: btn.getAttribute('data-key') }));
    });
  });

  rotateBtn.addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'rotate' }));
    }
  });

  resetBtn.addEventListener('click', () => {
    waitingForKey = true;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'reset-video' }));
      showToast(t('已重新請求關鍵影格'), '');
    } else {
      connectWs();
    }
  });

  // Screenshots: the camera saves a full-resolution PNG to the Desktop; the menu can copy it instead.
  function setShotMenuOpen(open) {
    shotMenu.classList.toggle('hidden', !open);
    shotMenuBtn.setAttribute('aria-expanded', String(open));
  }

  function takeScreenshot(target) {
    setShotMenuOpen(false);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showToast(t('尚未連線手機'), 'error');
      return;
    }
    shotBtn.disabled = true;
    shotMenuBtn.disabled = true;
    ws.send(JSON.stringify({ type: 'screenshot', target }));
    showToast(t('截圖中…'), '');
  }

  shotBtn.addEventListener('click', () => takeScreenshot('clipboard'));
  shotMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setShotMenuOpen(shotMenu.classList.contains('hidden'));
  });
  shotMenu.querySelectorAll('[data-shot]').forEach((item) => {
    item.addEventListener('click', () => takeScreenshot(item.getAttribute('data-shot')));
  });
  document.addEventListener('click', (e) => {
    if (!shotMenu.contains(e.target)) setShotMenuOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !shotMenu.classList.contains('hidden')) {
      e.stopPropagation();
      setShotMenuOpen(false);
    }
  }, true);

  // Renaming: the select is swapped for an input. Enter or leaving the field saves, Esc cancels,
  // and an empty name goes back to the phone's own name.

  for (const btn of viewButtons) {
    btn.addEventListener('click', () => {
      const view = btn.getAttribute('data-view');
      if (view === currentView || !ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'set-view', view }));
    });
  }

  closeBgBtn.addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'close-background' }));
  });

  screenPowerBtn.addEventListener('click', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'screen-power', on: screenOff }));
    showToast(screenOff ? t('正在打開手機螢幕…') : t('手機螢幕已關閉，這裡照樣能操作'));
  });

  // --- Wireless connection sheet ---
  let wifiRecent = [];
  let wifiBusy = false;

  function appendWifiOption() {
    const opt = document.createElement('option');
    opt.value = WIFI_OPTION;
    opt.textContent = t('＋ 無線連線…');
    deviceSelect.appendChild(opt);
  }

  function sendWs(obj) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showToast(t('和背景服務的連線中斷，請稍後再試'), 'error');
      return false;
    }
    ws.send(JSON.stringify(obj));
    return true;
  }

  function setQrStatus(text, kind) {
    wifiQrStatus.textContent = text;
    wifiQrStatus.className = 'status' + (kind ? ' ' + kind : '');
  }

  function openWifiSheet() {
    closeSimSheet();
    wifiSheet.classList.remove('hidden');
    wifiQr.classList.add('hidden');
    wifiQrRetry.classList.add('hidden');
    setQrStatus(t('正在產生 QR 碼…'));
    renderWifiDevices();
    sendWs({ type: 'wifi-open' });
  }

  function closeWifiSheet() {
    if (wifiSheet.classList.contains('hidden')) return;
    wifiSheet.classList.add('hidden');
    sendWs({ type: 'wifi-close' });
  }

  function rowItem(title, sub, buttonLabel, onClick, disabled = false) {
    const row = document.createElement('div');
    row.className = 'row-item';
    const text = document.createElement('div');
    text.className = 'row-text';
    text.textContent = title;
    if (sub) {
      const subEl = document.createElement('div');
      subEl.className = 'row-sub';
      subEl.textContent = sub;
      text.appendChild(subEl);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'small-btn';
    btn.textContent = buttonLabel;
    btn.disabled = wifiBusy || disabled;
    btn.addEventListener('click', onClick);
    row.append(text, btn);
    return row;
  }

  function renderWifiDevices() {
    const ready = knownDevices.filter((d) => d.state === 'device');
    const usb = ready.filter((d) => d.usbSerial);
    const wifi = ready.filter((d) => d.wifiSerials && d.wifiSerials.length > 0);
    const shortAddress = (serial) => serial.replace(/\._adb-tls-connect\._tcp$/, t('（無線調試）'));

    wifiUsbList.replaceChildren(...usb.map((d) => {
      const ready2 = d.wifiSerials.length > 0;
      return rowItem(
        d.label || d.serial,
        ready2 ? t('Wi-Fi 已準備好，拔掉 USB 線會自動改用 Wi-Fi') : '',
        ready2 ? t('已準備') : t('準備 Wi-Fi'),
        () => runWifi({ type: 'wifi-usb', serial: d.usbSerial }, t('正在幫 {0} 準備 Wi-Fi 連線…', d.label || d.serial)),
        ready2
      );
    }));
    wifiUsbSection.classList.toggle('hidden', usb.length === 0);

    wifiConnectedList.replaceChildren(...wifi.map((d) => rowItem(
      d.label || d.serial,
      shortAddress(d.wifiSerials[0]),
      t('中斷'),
      () => runWifi({ type: 'wifi-disconnect', address: d.wifiSerials[0] }, t('正在中斷 Wi-Fi 連線…'))
    )));
    wifiConnectedSection.classList.toggle('hidden', wifi.length === 0);

    const connected = new Set(wifi.flatMap((d) => d.wifiSerials));
    const recent = wifiRecent.filter((h) => !connected.has(h.address));
    wifiRecentList.replaceChildren(...recent.map((h) => rowItem(
      h.address,
      '',
      t('連線'),
      () => runWifi({ type: 'wifi-connect', address: h.address }, t('正在連線到 {0}…', h.address))
    )));
    wifiRecentSection.classList.toggle('hidden', recent.length === 0);
  }

  function setWifiBusy(busy) {
    wifiBusy = busy;
    pairBtn.disabled = busy;
    connectBtn.disabled = busy;
    renderWifiDevices();
  }

  function runWifi(message, progressText) {
    if (wifiBusy || !sendWs(message)) return;
    setWifiBusy(true);
    showToast(progressText);
  }

  function onWifiResult(msg) {
    setWifiBusy(false);
    if (!msg.ok) {
      showToast(msg.message || t('無線連線失敗'), 'error');
      return;
    }
    if (msg.action === 'wifi-disconnect') {
      showToast(t('已中斷 Wi-Fi 連線'));
      return;
    }
    showToast(msg.action === 'wifi-usb' ? t('Wi-Fi 已準備好，拔掉 USB 線會自動改用 Wi-Fi') : t('已用 Wi-Fi 連上手機'), 'agent');
    pairCode.value = '';
    // A phone prepared from USB keeps using USB until the cable is pulled.
    if (msg.serial && msg.action !== 'wifi-usb') {
      // Show the phone that was just connected.
      waitingForKey = true;
      sendWs({ type: 'select-device', serial: msg.serial });
    }
    closeWifiSheet();
  }

  function onWifiQr(msg) {
    if (wifiSheet.classList.contains('hidden')) return;
    if (msg.state === 'image') {
      wifiQr.src = msg.image;
      wifiQr.classList.remove('hidden');
      return;
    }
    if (msg.state === 'waiting' || msg.state === 'pairing' || msg.state === 'connecting') {
      setQrStatus(msg.message);
      return;
    }
    if (msg.state === 'done') {
      setQrStatus(msg.message, 'ok');
      showToast(t('已用 Wi-Fi 連上手機'), 'agent');
      if (msg.serial) {
        waitingForKey = true;
        sendWs({ type: 'select-device', serial: msg.serial });
      }
      setTimeout(closeWifiSheet, 900);
      return;
    }
    // failed / expired / unavailable
    setQrStatus(msg.message, 'error');
    if (msg.state !== 'unavailable') wifiQr.classList.add('hidden');
    wifiQrRetry.classList.toggle('hidden', msg.state === 'unavailable');
  }

  placeholderWifiBtn.addEventListener('click', openWifiSheet);
  wifiCloseBtn.addEventListener('click', closeWifiSheet);
  wifiQrRetry.addEventListener('click', openWifiSheet);
  pairBtn.addEventListener('click', () => {
    runWifi({ type: 'wifi-pair', address: pairAddr.value.trim(), code: pairCode.value.trim() }, t('正在配對…'));
  });
  connectBtn.addEventListener('click', () => {
    runWifi({ type: 'wifi-connect', address: connectAddr.value.trim() }, t('正在連線…'));
  });
  for (const [input, btn] of [[pairCode, pairBtn], [pairAddr, pairBtn], [connectAddr, connectBtn]]) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) btn.click();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !wifiSheet.classList.contains('hidden')) {
      e.stopPropagation();
      closeWifiSheet();
    }
  }, true);

  // ==========================================================================
  // SIM cards: the menu shows the first SIM's number; the SIM sheet lists every card and lets
  // the user type a number the SIM does not store.
  // ==========================================================================
  function primaryNumber(d) {
    const sim = (d.sims || []).find((s) => s.number);
    return sim ? sim.number : '';
  }

  // The menu is narrow, so a mainland China number drops its +86: "+8613812341234" -> "13812341234".
  function menuNumber(number) {
    const n = String(number).trim();
    return /^\+86\d{11}$/.test(n.replace(/[\s\-()]/g, '')) ? n.replace(/[\s\-()]/g, '').slice(3) : n;
  }

  const SIM_SOURCE_TEXT = { sim: t('號碼來自 SIM 卡'), manual: t('號碼是自己填的'), '': t('讀不到號碼') };

  function setSimStatus(text, kind) {
    simStatus.textContent = text;
    simStatus.className = 'status' + (kind ? ' ' + kind : '');
    simStatus.classList.toggle('hidden', !text);
  }

  function simItem(device, sim) {
    const section = document.createElement('section');
    section.className = 'sim-item';
    const head = document.createElement('h3');
    const title = document.createElement('span');
    title.textContent = t('卡 {0}', sim.slot) + (sim.carrier ? ` · ${sim.carrier}` : '');
    const source = document.createElement('span');
    source.className = 'sim-source';
    source.textContent = SIM_SOURCE_TEXT[sim.numberSource || ''];
    head.append(title, source);

    const row = document.createElement('div');
    row.className = 'form-row';
    const input = document.createElement('input');
    input.className = 'text-input';
    input.type = 'tel';
    input.maxLength = 24;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = sim.number || '';
    input.placeholder = sim.simNumber || t('沒有號碼，可以自己填');
    input.setAttribute('aria-label', t('卡 {0} 的電話號碼', sim.slot));
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'small-btn';
    save.textContent = t('儲存');
    const submit = () => {
      const value = input.value.trim();
      // Saving the number the SIM already reports is the same as not typing one.
      const number = value === (sim.simNumber || '') ? '' : value;
      if (number === (sim.numberSource === 'manual' ? sim.number : '')) {
        setSimStatus(t('號碼沒有變更'), '');
        return;
      }
      if (sendWs({ type: 'set-sim-number', serial: device.serial, slot: sim.slot, number })) {
        setSimStatus(number ? t('已儲存卡 {0} 的號碼', sim.slot) : t('卡 {0} 改回 SIM 卡上的號碼', sim.slot), 'ok');
      }
    };
    save.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    row.append(input, save);

    section.append(head, row);
    if (sim.iccid) {
      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = t('SIM 卡序號（ICCID）：{0}', sim.iccid);
      section.appendChild(sub);
    }
    return section;
  }

  function renderSimSheet() {
    // Keep what the user is typing; the list is rebuilt once the field loses focus.
    if (simList.contains(document.activeElement)) return;
    const device = currentDevice();
    simSheetTitle.textContent = device ? t('SIM 卡 · {0}', device.label || device.serial) : t('SIM 卡');
    if (!device) {
      simList.replaceChildren(emptyNote(t('尚未連線手機')));
      return;
    }
    if (!device.sims) {
      simList.replaceChildren(emptyNote(t('正在讀取 SIM 卡…')));
      return;
    }
    if (device.sims.length === 0) {
      simList.replaceChildren(emptyNote(device.simError || t('這支手機沒有插 SIM 卡')));
      return;
    }
    simList.replaceChildren(...device.sims.map((sim) => simItem(device, sim)));
  }

  function emptyNote(text) {
    const note = document.createElement('div');
    note.className = 'sim-empty';
    note.textContent = text;
    return note;
  }

  function openSimSheet() {
    const device = currentDevice();
    if (!device) {
      showToast(t('尚未連線手機'), 'error');
      return;
    }
    closeWifiSheet();
    setSimStatus('', '');
    simSheet.classList.remove('hidden');
    renderSimSheet();
    // Read the cards again, in case one was swapped since the phone was connected.
    sendWs({ type: 'reread-sims', serial: device.serial });
  }

  function closeSimSheet() {
    simSheet.classList.add('hidden');
  }

  simBtn.addEventListener('click', () => {
    if (simSheet.classList.contains('hidden')) openSimSheet();
    else closeSimSheet();
  });
  simCloseBtn.addEventListener('click', closeSimSheet);
  simList.addEventListener('focusout', () => setTimeout(() => {
    if (!simSheet.classList.contains('hidden') && !simList.contains(document.activeElement)) renderSimSheet();
  }, 0));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !simSheet.classList.contains('hidden')) {
      e.stopPropagation();
      closeSimSheet();
    }
  }, true);

  // The phone being shown, whichever of its connections (USB or Wi-Fi) the stream uses.
  function currentDevice() {
    return knownDevices.find((d) => (d.connections || [d]).some((c) => c.serial === currentSerial)) || null;
  }

  function setRenaming(on) {
    renameInput.classList.toggle('hidden', !on);
    deviceSelect.classList.toggle('hidden', on);
    renameBtn.classList.toggle('hidden', on);
  }

  renameBtn.addEventListener('click', () => {
    const device = currentDevice();
    if (!device) {
      showToast(t('尚未連線手機'), 'error');
      return;
    }
    renameInput.value = device.alias || device.name || device.model;
    renameInput.placeholder = device.name || device.model;
    setRenaming(true);
    renameInput.focus();
    renameInput.select();
  });

  function finishRename(save) {
    if (renameInput.classList.contains('hidden')) return;
    const device = currentDevice();
    setRenaming(false);
    if (!save || !device) return;
    const value = renameInput.value.trim();
    const name = value === (device.name || device.model) ? '' : value;
    if (name === (device.alias || '')) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showToast(t('尚未連線，名稱沒有儲存'), 'error');
      return;
    }
    ws.send(JSON.stringify({ type: 'rename-device', serial: device.serial, name }));
    showToast(name ? t('已改名為「{0}」', name) : t('已恢復手機本身的名稱'), '');
  }

  renameInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      finishRename(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishRename(false);
    }
  });
  renameInput.addEventListener('blur', () => finishRename(true));

  deviceSelect.addEventListener('change', () => {
    if (deviceSelect.value === WIFI_OPTION) {
      const phone = currentDevice();
      deviceSelect.value = phone ? phone.serial : '';
      openWifiSheet();
      return;
    }
    if (!deviceSelect.value || !ws || ws.readyState !== WebSocket.OPEN) return;
    waitingForKey = true;
    ws.send(JSON.stringify({ type: 'select-device', serial: deviceSelect.value }));
  });

  // Overlay loop for active touch dot & green Agent overlays
  function drawOverlay(now) {
    const w = overlayCanvas.width;
    const h = overlayCanvas.height;
    octx.clearRect(0, 0, w, h);

    if (activePointer) {
      octx.fillStyle = 'rgba(59, 130, 246, 0.55)';
      octx.beginPath();
      octx.arc(activePointer.nx * w, activePointer.ny * h, 10, 0, Math.PI * 2);
      octx.fill();
    }

    ripples = ripples.filter((r) => now - r.start < r.dur);
    for (const r of ripples) {
      const p = (now - r.start) / r.dur;
      octx.save();
      octx.globalAlpha = 1 - p;
      octx.strokeStyle = r.color;
      octx.fillStyle = r.color;
      if (r.kind === 'tap') {
        octx.lineWidth = 2.5;
        octx.beginPath();
        octx.arc(r.x * w, r.y * h, 6 + p * 18, 0, Math.PI * 2);
        octx.stroke();
        octx.beginPath();
        octx.arc(r.x * w, r.y * h, 3.5, 0, Math.PI * 2);
        octx.fill();
      } else if (r.kind === 'swipe') {
        octx.lineWidth = 3.5;
        octx.lineCap = 'round';
        octx.beginPath();
        octx.moveTo(r.x1 * w, r.y1 * h);
        octx.lineTo(r.x2 * w, r.y2 * h);
        octx.stroke();
      }
      octx.restore();
    }
    requestAnimationFrame(drawOverlay);
  }
  requestAnimationFrame(drawOverlay);

  function connectWs() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      liveDot.classList.add('live');
      fpsBadge.textContent = t('已連線 · H.264');
      if (gridMode) sendWs({ type: 'set-view', view: 'none' });
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        if (bytes.length === 0) return;
        const op = bytes[0];
        if (op === 0x01 && bytes.length >= 17) {
          const dv = new DataView(event.data);
          videoW = dv.getUint32(1, false);
          videoH = dv.getUint32(5, false);
          layoutCanvas();
        } else if (op === 0x02 && bytes.length > 10) {
          const flags = bytes[1];
          const dv = new DataView(event.data);
          const ptsHi = dv.getUint32(2, false);
          const ptsLo = dv.getUint32(6, false);
          const ptsUs = ptsHi * 4294967296 + ptsLo;
          handleH264Packet(flags, ptsUs, bytes.subarray(10));
        } else if (op === 0x03 && bytes.length > 10) {
          const dv = new DataView(event.data);
          const ptsUs = dv.getUint32(2, false) * 4294967296 + dv.getUint32(6, false);
          handleAudioPacket(bytes[1], ptsUs, bytes.slice(10));
        }
        return;
      }

      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'status') {
        applyViewState(msg);
        updateDevices(msg);
      } else if (msg.type === 'background-closed') {
        showToast(t('背景畫面已關閉'));
      } else if (msg.type === 'action' && msg.source === 'agent') {
        const now = performance.now();
        if (msg.kind === 'tap') {
          ripples.push({ kind: 'tap', x: msg.nx, y: msg.ny, color: '#22c55e', start: now, dur: 650 });
        } else if (msg.kind === 'swipe') {
          ripples.push({ kind: 'swipe', x1: msg.nx1, y1: msg.ny1, x2: msg.nx2, y2: msg.ny2, color: '#22c55e', start: now, dur: 750 });
        }
        if (msg.label) showToast(msg.label, 'agent');
      } else if (msg.type === 'screenshot') {
        shotBtn.disabled = false;
        shotMenuBtn.disabled = false;
        if (!msg.ok) showToast(t('截圖失敗：{0}', msg.message), 'error');
        else showToast(msg.target === 'clipboard' ? t('截圖已複製到剪貼簿') : t('已儲存到桌面：{0}', msg.name), 'agent');
      } else if (msg.type === 'clipboard-push') {
        clipPushRow.classList.toggle('hidden', !msg.supported);
        clipPushToggle.checked = Boolean(msg.enabled);
      } else if (msg.type === 'clipboard') {
        showToast(msg.direction === 'to-host' ? t('已複製到電腦剪貼簿') : t('電腦剪貼簿已同步到手機'));
      } else if (msg.type === 'transport-switch') {
        showToast(msg.transport === 'wifi' ? t('已拔線，改用 Wi-Fi 連線') : t('已插上 USB，改用 USB 連線'), 'agent');
      } else if (msg.type === 'audio-state') {
        onAudioState(msg);
      } else if (msg.type === 'recording') {
        onRecording(msg);
      } else if (msg.type === 'sync-input') {
        syncInput = Boolean(msg.enabled);
        syncToggle.checked = syncInput;
        renderGridSync();
      } else if (msg.type === 'open-wifi-sheet') {
        if (!tileSerial) openWifiSheet();
      } else if (msg.type === 'wifi-state') {
        wifiRecent = Array.isArray(msg.recent) ? msg.recent : [];
        renderWifiDevices();
      } else if (msg.type === 'wifi-qr') {
        onWifiQr(msg);
      } else if (msg.type === 'wifi-result') {
        onWifiResult(msg);
      } else if (msg.type === 'error') {
        showToast(msg.message || t('連線錯誤'), 'error');
        if (!hasDrawnFrame) {
          placeholderTitle.textContent = t('還沒有連上手機');
          placeholderSub.textContent = msg.message || '';
          placeholderWifiBtn.classList.remove('hidden');
        }
      }
    };

    ws.onclose = () => {
      liveDot.classList.remove('live');
      fpsBadge.textContent = t('重連中…');
      setTimeout(connectWs, 1200);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  // ==========================================================================
  // Phone sound: Opus packets decoded with WebCodecs and played through Web Audio. Each
  // decoded block is scheduled right after the previous one; when the queue drifts too far
  // ahead or falls behind, it restarts a little ahead of now to keep the delay short.
  // ==========================================================================
  let audioOn = false;
  let audioCtx = null;
  let audioDecoder = null;
  let audioNextTime = 0;
  const AUDIO_LEAD = 0.06;
  const AUDIO_MAX_AHEAD = 0.35;

  function closeAudioDecoder() {
    if (audioDecoder && audioDecoder.state !== 'closed') {
      try { audioDecoder.close(); } catch {}
    }
    audioDecoder = null;
  }

  function playAudioData(data) {
    if (!audioCtx || !audioOn) {
      data.close();
      return;
    }
    const channels = data.numberOfChannels;
    const frames = data.numberOfFrames;
    const buffer = audioCtx.createBuffer(channels, frames, data.sampleRate);
    for (let c = 0; c < channels; c += 1) {
      data.copyTo(buffer.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
    }
    data.close();
    const now = audioCtx.currentTime;
    if (audioNextTime < now + 0.01 || audioNextTime > now + AUDIO_MAX_AHEAD) audioNextTime = now + AUDIO_LEAD;
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(audioCtx.destination);
    src.start(audioNextTime);
    audioNextTime += buffer.duration;
  }

  function handleAudioPacket(flags, ptsUs, payload) {
    if (!audioOn) return;
    if (flags & 1) {
      closeAudioDecoder();
      if (typeof AudioDecoder === 'undefined') {
        showToast(t('這個瀏覽器不能播放手機聲音'), 'error');
        return;
      }
      audioDecoder = new AudioDecoder({
        output: playAudioData,
        error: () => closeAudioDecoder()
      });
      audioDecoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: payload });
      return;
    }
    if (!audioDecoder || audioDecoder.state !== 'configured') return;
    try {
      audioDecoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: ptsUs, data: payload }));
    } catch {
      closeAudioDecoder();
    }
  }

  function setAudioButton(on) {
    audioBtn.setAttribute('aria-pressed', String(on));
    const title = on ? t('停止傳送手機聲音（手機恢復自己出聲）') : t('把手機聲音傳到電腦（期間手機本身不出聲）');
    audioBtn.title = title;
    audioBtn.setAttribute('aria-label', title);
  }

  function onAudioState(msg) {
    if (msg.error && audioOn) {
      showToast(msg.error, 'error');
      audioOn = false;
      closeAudioDecoder();
      sendWs({ type: 'audio', enabled: false });
    }
    setAudioButton(audioOn);
  }

  audioBtn.addEventListener('click', () => {
    audioOn = !audioOn;
    if (audioOn) {
      // Created on the click so the browser lets it play.
      if (!audioCtx) audioCtx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      audioCtx.resume().catch(() => {});
      audioNextTime = 0;
    } else {
      closeAudioDecoder();
    }
    setAudioButton(audioOn);
    if (!sendWs({ type: 'audio', enabled: audioOn })) {
      audioOn = false;
      setAudioButton(false);
    } else if (audioOn) {
      showToast(t('手機聲音傳到電腦中，手機本身暫時不出聲'), 'agent');
    }
  });

  // ==========================================================================
  // Recording: the worker writes the stream into an MP4 on the Desktop.
  // ==========================================================================
  let recTimer = null;
  let recStartedAt = 0;

  function renderRecBadge() {
    const secs = Math.max(0, Math.floor((Date.now() - recStartedAt) / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    recBadge.textContent = t('● 錄影 {0}:{1}', mm, ss);
  }

  function onRecording(msg) {
    const active = Boolean(msg.active);
    recordBtn.setAttribute('aria-pressed', String(active));
    recordBtn.disabled = false;
    const title = active ? t('停止錄影並存到桌面') : t('開始錄影（存成 MP4 到桌面）');
    recordBtn.title = title;
    recordBtn.setAttribute('aria-label', title);
    recBadge.classList.toggle('hidden', !active);
    clearInterval(recTimer);
    recTimer = null;
    if (active) {
      recStartedAt = msg.startedAt || Date.now();
      renderRecBadge();
      recTimer = setInterval(renderRecBadge, 500);
    }
    if (msg.saved) {
      const why = msg.saved.reason === 'rotated' ? t('畫面旋轉，錄影已結束。') : msg.saved.reason === 'stream-ended' ? t('畫面中斷，錄影已結束。') : '';
      showToast(msg.saved.onDesktop
        ? t('{0}已存到桌面：{1}（{2} 秒）', why, msg.saved.name, msg.saved.seconds)
        : t('{0}已存到 {1}（{2} 秒）', why, msg.saved.file, msg.saved.seconds), 'agent');
    } else if (msg.failed) {
      showToast(t('錄影失敗：{0}', msg.failed), 'error');
    }
  }

  function toggleRecording() {
    const active = recordBtn.getAttribute('aria-pressed') === 'true';
    if (sendWs({ type: 'record', action: active ? 'stop' : 'start' })) {
      recordBtn.disabled = true;
      setTimeout(() => { recordBtn.disabled = false; }, 1500);
      if (!active) showToast(audioOn ? t('開始錄影（含手機聲音）') : t('開始錄影'), 'agent');
    }
  }

  recordBtn.addEventListener('click', toggleRecording);
  recBadge.addEventListener('click', toggleRecording);

  // ==========================================================================
  // Dropping files on the screen sends them to this phone: an APK is installed, anything else
  // goes into the phone's Download folder.
  // ==========================================================================
  let dragDepth = 0;
  let uploading = false;
  const uploadQueue = [];

  const hasFiles = (e) => Array.from(e.dataTransfer ? e.dataTransfer.types : []).includes('Files');

  stage.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    dropHint.classList.remove('hidden');
  });
  stage.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  stage.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropHint.classList.add('hidden');
  });
  stage.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropHint.classList.add('hidden');
    const files = Array.from(e.dataTransfer.files || []).filter((f) => f.size > 0 || f.type);
    if (files.length === 0) {
      showToast(t('只能傳檔案，不能傳資料夾'), 'error');
      return;
    }
    uploadQueue.push(...files.map((file) => ({ file, serial: currentSerial })));
    pumpUploads();
  });

  function uploadOne(file, serial) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      const q = new URLSearchParams({ token, serial, name: file.name });
      xhr.open('POST', `/upload?${q}`);
      const isApk = /\.apk$/i.test(file.name);
      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.floor((ev.loaded / ev.total) * 100);
        showToast(pct < 100 ? t('正在傳送 {0}… {1}%', file.name, pct) : isApk ? t('正在安裝 {0}…（手機可能要你按允許）', file.name) : t('正在存到手機…'), 'agent');
      };
      xhr.onload = () => {
        let res = null;
        try { res = JSON.parse(xhr.responseText); } catch {}
        if (res && res.ok) {
          showToast(res.kind === 'install' ? t('已安裝 {0}', res.name) : t('已傳到手機的 Download：{0}', res.name), 'agent');
        } else {
          showToast(t('{0} 傳送失敗：{1}', file.name, (res && res.message) || `HTTP ${xhr.status}`), 'error');
        }
        resolve();
      };
      xhr.onerror = () => {
        showToast(t('{0} 傳送失敗：和背景服務的連線中斷', file.name), 'error');
        resolve();
      };
      showToast(isApk ? t('正在傳送並安裝 {0}…', file.name) : t('正在傳送 {0}…', file.name), 'agent');
      xhr.send(file);
    });
  }

  async function pumpUploads() {
    if (uploading) return;
    uploading = true;
    while (uploadQueue.length > 0) {
      const { file, serial } = uploadQueue.shift();
      await uploadOne(file, serial);
    }
    uploading = false;
  }

  // ==========================================================================
  // Multi-phone view (sidebar page only): one tile per connected phone, each tile a viewer
  // page of its own (`?tile=<serial>`) with its own stream, input and keyboard.
  // ==========================================================================
  let gridMode = false;
  let gridRestoreChecked = false;
  let syncInput = false;
  const tileEls = new Map(); // phone id -> { el, iframe, label, screen }

  const readyPhones = () => knownDevices.filter((d) => d.state === 'device');
  const phoneKey = (d) => d.id || d.serial;

  function afterDevicesChange(devices) {
    if (tileSerial) return;
    const ready = devices.filter((d) => d.state === 'device');
    gridBtn.classList.toggle('hidden', ready.length < 2 && !gridMode);
    if (!gridRestoreChecked && ready.length > 0) {
      gridRestoreChecked = true;
      let saved = false;
      try { saved = localStorage.getItem(GRID_KEY) === '1'; } catch {}
      if (saved && ready.length >= 2) {
        knownDevices = devices;
        enterGrid();
        return;
      }
    }
    if (gridMode) {
      knownDevices = devices;
      renderGrid();
    }
  }

  function setGridSaved(on) {
    try { localStorage.setItem(GRID_KEY, on ? '1' : '0'); } catch {}
  }

  function enterGrid() {
    if (tileSerial || gridMode) return;
    gridMode = true;
    setGridSaved(true);
    closeWifiSheet();
    document.body.classList.add('grid-mode');
    gridView.classList.remove('hidden');
    gridTitle.classList.remove('hidden');
    gridBtn.setAttribute('aria-pressed', 'true');
    gridBtn.title = t('回到單支手機');
    gridBtn.setAttribute('aria-label', t('回到單支手機'));
    sendWs({ type: 'set-view', view: 'none' });
    resetDecoder();
    renderGrid();
  }

  function exitGrid(serial) {
    if (!gridMode) return;
    gridMode = false;
    setGridSaved(false);
    document.body.classList.remove('grid-mode');
    gridView.classList.add('hidden');
    gridTitle.classList.add('hidden');
    gridBtn.setAttribute('aria-pressed', 'false');
    gridBtn.title = t('同時看多支手機');
    gridBtn.setAttribute('aria-label', t('同時看多支手機'));
    // Removing the tile pages closes their streams.
    for (const tile of tileEls.values()) tile.el.remove();
    tileEls.clear();
    gridBtn.classList.toggle('hidden', readyPhones().length < 2);
    hasDrawnFrame = false;
    waitingForKey = true;
    sendWs({ type: 'set-view', view: 'main' });
    if (serial && serial !== currentSerial) sendWs({ type: 'select-device', serial });
    requestAnimationFrame(layoutCanvas);
  }

  function tileHeight(tile, width) {
    const screen = tile.screen || { width: 9, height: 19.5 };
    // Screen at the tile's width plus the navigation keys under it.
    return Math.round((width - 14) * (screen.height / Math.max(1, screen.width))) + 50;
  }

  function sizeTiles() {
    for (const tile of tileEls.values()) {
      const width = tile.el.clientWidth;
      if (width > 0) tile.iframe.style.height = tileHeight(tile, width) + 'px';
    }
  }

  new ResizeObserver(sizeTiles).observe(gridTiles);

  function renderGridSync() {
    for (const tile of tileEls.values()) tile.el.classList.toggle('synced', syncInput);
    gridHint.textContent = syncInput ? t('操作任何一支，其他手機會跟著做') : '';
  }

  function renderGrid() {
    const phones = readyPhones().slice(0, GRID_MAX);
    const keep = new Set(phones.map(phoneKey));
    for (const [key, tile] of tileEls) {
      if (!keep.has(key)) {
        tile.el.remove();
        tileEls.delete(key);
      }
    }
    for (const d of phones) {
      const key = phoneKey(d);
      let tile = tileEls.get(key);
      if (!tile) {
        const el = document.createElement('div');
        el.className = 'tile';
        const head = document.createElement('div');
        head.className = 'tile-head';
        const label = document.createElement('span');
        const zoom = document.createElement('button');
        zoom.type = 'button';
        zoom.className = 'icon-btn';
        zoom.textContent = t('放大');
        zoom.title = t('只看這支手機');
        head.append(label, zoom);
        const iframe = document.createElement('iframe');
        // The stream is tied to the phone, not to one connection; the tile follows USB / Wi-Fi.
        iframe.src = `/viewer?token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}&tile=${encodeURIComponent(d.serial)}`;
        iframe.title = d.label || d.serial;
        el.append(head, iframe);
        gridTiles.appendChild(el);
        tile = { el, iframe, label, zoom, screen: d.screen, serial: d.serial };
        tileEls.set(key, tile);
      }
      tile.serial = d.serial;
      tile.screen = d.screen || tile.screen;
      const tileNumber = primaryNumber(d);
      tile.label.textContent = (d.label || d.serial) + (tileNumber ? ` · ${menuNumber(tileNumber)}` : '');
      tile.label.title = `${d.model} · ${d.serial}`;
      tile.zoom.onclick = () => exitGrid(tile.serial);
    }
    const more = readyPhones().length - phones.length;
    gridTitle.textContent = t('多機畫面 · {0} 支', phones.length) + (more > 0 ? t('（另有 {0} 支未顯示）', more) : '');
    renderGridSync();
    sizeTiles();
  }

  if (!tileSerial) {
    gridBtn.addEventListener('click', () => {
      if (gridMode) exitGrid();
      else enterGrid();
    });
    syncToggle.addEventListener('change', () => {
      sendWs({ type: 'sync-input', enabled: syncToggle.checked });
    });
  }

  connectWs();
})();
