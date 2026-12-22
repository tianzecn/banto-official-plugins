'use strict';

// Sends a computer file to a phone: an APK is installed, anything else is copied into the
// phone's Download folder (an existing file there is never overwritten).

const path = require('node:path');
const { t } = require('../i18n.js');

const PHONE_DIR = '/sdcard/Download';
// The phone may ask the user to confirm the install; an agent call may wait at most 2 minutes.
const INSTALL_TIMEOUT_MS = 110000;
const PUSH_TIMEOUT_MS = 600000;

// Common `adb install` failures, explained. Translated when shown.
const INSTALL_ERRORS = [
  [/INSTALL_FAILED_USER_RESTRICTED|INSTALL_CANCELED_BY_USER/, '手機拒絕了安裝：請在手機上按「允許」，小米手機還要在開發者選項打開「USB 安裝」'],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/, '手機上已經有更新版本的這個 App，不能裝舊版'],
  [/INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_SHARED_USER_INCOMPATIBLE/, '手機上的同名 App 簽章不同，要先解除安裝舊的才能裝'],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE/, '手機空間不足'],
  [/INSTALL_FAILED_NO_MATCHING_ABIS/, '這個 APK 不支援這支手機的處理器'],
  [/INSTALL_FAILED_OLDER_SDK/, '這個 APK 需要更新的 Android 版本'],
  [/INSTALL_PARSE_FAILED|INSTALL_FAILED_INVALID_APK/, '檔案不是有效的 APK']
];

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// File names come from the computer; keep them to one plain path segment.
function safeName(name) {
  const base = path.basename(String(name || '')).replace(/[\u0000-\u001f\\/:]/g, '_').trim();
  return (base && base !== '.' && base !== '..' ? base : 'file').slice(0, 150);
}

function createTransfer({ execAdb }) {
  async function phoneHasFile(serial, remote) {
    const { stdout } = await execAdb(['-s', serial, 'shell', `[ -e ${shQuote(remote)} ] && echo yes || echo no`], 8000);
    return stdout.trim() === 'yes';
  }

  async function freeRemotePath(serial, name) {
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    for (let i = 1; i < 100; i += 1) {
      const remote = `${PHONE_DIR}/${i === 1 ? name : `${base} (${i})${ext}`}`;
      if (!(await phoneHasFile(serial, remote))) return remote;
    }
    throw new Error(t('手機的 Download 資料夾裡同名檔案太多'));
  }

  async function install(serial, localPath) {
    try {
      await execAdb(['-s', serial, 'install', '-r', '-t', localPath], INSTALL_TIMEOUT_MS);
    } catch (err) {
      const known = INSTALL_ERRORS.find(([re]) => re.test(err.message));
      if (known) throw new Error(t(known[1]));
      if (err.killed) throw new Error(t('安裝逾時：手機可能在等你按「允許」'));
      throw new Error(t('安裝失敗：{0}', err.message.split('\n').pop()));
    }
  }

  // Returns { kind: 'install', name } or { kind: 'file', name, remotePath }.
  async function send(serial, localPath, originalName) {
    const name = safeName(originalName);
    if (/\.apk$/i.test(name)) {
      await install(serial, localPath);
      return { kind: 'install', name };
    }
    const remotePath = await freeRemotePath(serial, name);
    await execAdb(['-s', serial, 'push', localPath, remotePath], PUSH_TIMEOUT_MS);
    // Lets gallery and music apps see the file right away on older Android versions; newer
    // versions index files written to shared storage by themselves.
    await execAdb(['-s', serial, 'shell', `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${shQuote(`file://${encodeURI(remotePath)}`)}`], 8000)
      .catch(() => {});
    return { kind: 'file', name: path.posix.basename(remotePath), remotePath };
  }

  return { send, safeName };
}

module.exports = { createTransfer };
