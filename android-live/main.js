'use strict';

const channel = new BroadcastChannel('android-live-v2');

let currentViewerUrl = '';
let holding = null;
let locale = '';

// The host is the only source of the language; uiLocale is missing on older hosts.
async function hostLocale() {
  if (!locale) {
    const res = await cindy.request({ kind: 'app-context' }).catch(() => null);
    const context = (res && res.context) || {};
    locale = context.uiLocale || context.locale || '';
  }
  return locale || 'en';
}

async function nodeCall(method, params, timeoutMs = 25000) {
  const res = await cindy.node.request({
    method,
    params: { ...(params || {}), locale: await hostLocale() },
    timeoutMs
  });
  if (!res || !res.ok) {
    throw new Error((res && res.message) || `Node request ${method} failed`);
  }
  return res.result;
}

function holdWhileRunning() {
  if (holding) return;
  holding = (async () => {
    try {
      for (;;) {
        const res = await cindy.node.request({ method: 'android/hold', params: {}, timeoutMs: 115000 });
        if (!res || !res.ok || !res.result || res.result.running !== true) break;
      }
    } catch {} finally {
      holding = null;
    }
  })();
}

channel.onmessage = async function (event) {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'ping' && typeof msg.id === 'string') {
    channel.postMessage({ type: 'ready', id: msg.id });
    return;
  }

  if (msg.type !== 'request' || typeof msg.id !== 'string') return;

  try {
    if (msg.action === 'viewer_url') {
      const res = await nodeCall('android/viewer_url', { serial: msg.serial || undefined }, 25000);
      currentViewerUrl = res.viewerUrl;
      holdWhileRunning();
      channel.postMessage({ type: 'response', id: msg.id, ok: true, result: res });
      return;
    }
    channel.postMessage({ type: 'response', id: msg.id, ok: false, message: `Unknown request: ${msg.action}` });
  } catch (err) {
    channel.postMessage({
      type: 'response',
      id: msg.id,
      ok: false,
      message: err && err.message ? err.message : String(err)
    });
  }
};

async function openTaskView(sessionId, viewerUrl) {
  let opened = null;
  if (typeof cindy.taskView === 'function') {
    opened = await cindy.taskView({ sessionId: sessionId || undefined });
  }
  if (!opened || !opened.ok) {
    opened = await cindy.preview({ url: viewerUrl, sessionId: sessionId || undefined, reuseExisting: true });
  }
  return Boolean(opened && opened.ok);
}

// 'main' or 'background'; anything else lets the worker pick (background while one is open).
function displayArg(args) {
  return args.display === 'main' || args.display === 'background' ? args.display : undefined;
}

async function reply(msg, result, images) {
  await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result, images });
}

cindy.onHostMessage(async function (msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'host-context-changed') {
    const context = msg.context || {};
    locale = context.uiLocale || context.locale || '';
    channel.postMessage({ type: 'locale' });
    return;
  }
  if (msg.type !== 'tool-call') return;

  const args = msg.args || {};

  try {
    if (msg.tool === 'list_devices') {
      const res = await nodeCall('android/devices', {}, 10000);
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'open_viewer') {
      const started = await nodeCall('android/start', { serial: args.serial || undefined }, 25000);
      currentViewerUrl = started.viewerUrl;
      holdWhileRunning();

      const opened = await openTaskView(msg.session_id, started.viewerUrl);
      channel.postMessage({ type: 'viewer', viewerUrl: started.viewerUrl, serial: started.serial });

      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: {
          serial: started.serial,
          model: started.model,
          screen: started.screen,
          video: started.video,
          engine: 'scrcpy-5.1-h264-60fps',
          taskViewOpened: opened
        }
      });
      return;
    }

    if (msg.tool === 'close_viewer') {
      const res = await nodeCall('android/stop', {}, 5000);
      currentViewerUrl = '';
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'tap') {
      const res = await nodeCall('android/input', {
        serial: args.serial || undefined,
        display: displayArg(args),
        kind: 'tap',
        x: args.x,
        y: args.y,
        source: 'agent'
      });
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'swipe') {
      const res = await nodeCall('android/input', {
        serial: args.serial || undefined,
        display: displayArg(args),
        kind: 'swipe',
        x1: args.x1,
        y1: args.y1,
        x2: args.x2,
        y2: args.y2,
        duration_ms: args.duration_ms || 260,
        source: 'agent'
      });
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'press_key') {
      const res = await nodeCall('android/input', {
        serial: args.serial || undefined,
        display: displayArg(args),
        kind: 'key',
        key: args.key,
        source: 'agent'
      });
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'input_text') {
      const res = await nodeCall('android/input', {
        serial: args.serial || undefined,
        display: displayArg(args),
        kind: 'text',
        text: args.text,
        source: 'agent'
      });
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'launch_app') {
      const res = await nodeCall('android/input', {
        serial: args.serial || undefined,
        display: displayArg(args),
        kind: 'launch',
        package_name: args.package_name,
        source: 'agent'
      });
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result: res });
      return;
    }

    if (msg.tool === 'screenshot') {
      const snap = await nodeCall('android/snapshot', { serial: args.serial || undefined, display: displayArg(args) }, 15000);
      const { b64, ...meta } = snap;
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: meta,
        images: b64 ? [{ data: b64 }] : undefined
      });
      return;
    }

    if (msg.tool === 'open_background') {
      const res = await nodeCall('android/background_start', {
        serial: args.serial || undefined,
        package_name: args.package_name || undefined
      }, 30000);
      currentViewerUrl = res.viewerUrl;
      holdWhileRunning();
      const opened = await openTaskView(msg.session_id, res.viewerUrl);
      channel.postMessage({ type: 'viewer', viewerUrl: res.viewerUrl, serial: res.serial });
      const { viewerUrl, devices, ...info } = res;
      await reply(msg, { ...info, taskViewOpened: opened });
      return;
    }

    if (msg.tool === 'close_background') {
      await reply(msg, await nodeCall('android/background_stop', {}, 5000));
      return;
    }

    if (msg.tool === 'get_ui_elements') {
      const res = await nodeCall('android/ui_elements', {
        serial: args.serial || undefined,
        display: displayArg(args)
      }, 25000);
      await reply(msg, res);
      return;
    }

    if (msg.tool === 'wifi' && args.action === 'connect') {
      const res = await nodeCall('android/wifi_connect', {
        serial: args.serial || undefined,
        address: args.address || undefined,
        pairing_code: args.pairing_code || undefined
      }, 60000);
      await reply(msg, res);
      return;
    }

    if (msg.tool === 'wifi' && args.action === 'disconnect') {
      await reply(msg, await nodeCall('android/wifi_disconnect', { address: args.address }, 15000));
      return;
    }

    if (msg.tool === 'wifi' && args.action === 'show_pairing') {
      const res = await nodeCall('android/show_wifi', {}, 10000);
      const opened = await openTaskView(msg.session_id, res.viewerUrl);
      channel.postMessage({ type: 'viewer', viewerUrl: res.viewerUrl });
      await reply(msg, { taskViewOpened: opened, note: res.note });
      return;
    }

    if (msg.tool === 'record_screen' && args.action === 'start') {
      const res = await nodeCall('android/record', { action: 'start', serial: args.serial || undefined, display: displayArg(args) }, 30000);
      holdWhileRunning();
      await reply(msg, res);
      return;
    }

    if (msg.tool === 'record_screen' && args.action === 'stop') {
      const res = await nodeCall('android/record', { action: 'stop' }, 30000);
      await reply(msg, res);
      return;
    }

    if (msg.tool === 'push_file') {
      const res = await nodeCall('android/push_file', { path: args.path, serial: args.serial || undefined }, 120000);
      await reply(msg, res);
      return;
    }

    if (msg.tool === 'set_screen_power') {
      const res = await nodeCall('android/screen_power', { on: args.on !== false, serial: args.serial || undefined }, 30000);
      holdWhileRunning();
      await reply(msg, res);
      return;
    }

    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'UNKNOWN_TOOL',
      message: `Unknown tool or action: ${msg.tool} ${args.action || ''}`.trim()
    });
  } catch (err) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'ANDROID_ACTION_FAILED',
      message: err && err.message ? err.message : String(err)
    });
  }
});
