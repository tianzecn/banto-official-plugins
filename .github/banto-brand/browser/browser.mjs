#!/usr/bin/env node
// Turns the my-browser plugin and its browser extension into Banto's own.
//
// Cindy and Banto cannot share one extension: the extension connects to the
// first desktop app it finds on ports 18810-18909, so with both apps running
// one of them never gets it. Banto therefore ships an extension with its own
// identity (identity.json): its own extension IDs, its own native messaging
// host and native registration folder, its own app links, name and icons.
//
// The upstream source stays untouched so upstream changes merge cleanly; this
// runs on the packaged plugin (from brand.mjs) and on the store upload build
// (the `store` command below).
//
// Usage: browser.mjs store <chrome|edge> <output-directory> [--development]
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brandEntry } from '../brand.mjs';

const here = import.meta.dirname;
const repository = path.resolve(here, '../../..');

export const BROWSER_PLUGIN_ID = 'my-browser';

// Upstream identity this transform replaces. If upstream adds another place
// that names it, assertNoCindyIdentity fails the build instead of shipping a
// half-converted extension.
const CINDY_NATIVE_HOST = 'com.makecindy.browser';
const CINDY_EXTENSION_IDS = ['dmbhhhdijpeaibfeocdcjhfefkgpkeef', 'knfakggmjekikpoimajlfaklaghmmdnd'];
const CINDY_STORE_URL = 'https://chromewebstore.google.com/detail/cindy/dmbhhhdijpeaibfeocdcjhfefkgpkeef';
const CINDY_DOWNLOAD_URL = 'https://cindy.app/download/';
const CINDY_NATIVE_ROOT = "'Cindy','browser-native'";
const CINDY_APP_LINK = /(['"`])cindy:\/\//g;

// Same rule as brand.mjs, but the extension and its tab group are Banto's
// here, so "Cindy Chrome" and "Cindy automation" are renamed too. Cindy
// release numbers (Cindy 0.1.140) still stay.
const CINDY = /(?<![\w\-./@])Cindy(?![\w\-/@]|\.(?:app|exe)\b| v?\d)/g;

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'vendor', 'native-host', 'native', '__tests__', 'test', 'tests']);
const SKIPPED_FILES = /^(?:package(?:-lock)?\.json|THIRD-PARTY-LICENSES\.txt|TRADEMARKS[^/]*|[^/]*(?:LICENSE|NOTICE)[^/]*)$/i;
const TEXT_FILES = /\.(?:json|js|mjs|cjs|html?|md|css|txt)$/i;

export function brandBrowserText(text) {
  return text.replace(CINDY, 'Banto');
}

export function loadIdentity(file = path.join(here, 'identity.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function extensionIdOfKey(key) {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

export function storeIds(identity) {
  return [identity.chrome.extensionId, identity.edge.extensionId].filter(Boolean);
}

export function allowedExtensionIds(identity) {
  return [...storeIds(identity), extensionIdOfKey(identity.developmentKey)];
}

// A plugin published to users must accept at least one store build: the
// development ID only works for a hand-loaded unpacked extension.
export function assertPublishable(identity) {
  if (storeIds(identity).length === 0) {
    throw new Error('identity.json has no Chrome Web Store or Edge Add-ons extension ID; Banto Chrome cannot be published yet');
  }
}

function storeUrl(identity) {
  return identity.chrome.storeUrl || identity.edge.storeUrl || identity.downloadUrl;
}

function kindOf(relative) {
  const segments = relative.split('/');
  const name = segments.at(-1);
  if (segments.slice(0, -1).some((segment) => SKIPPED_DIRECTORIES.has(segment))) return null;
  if (SKIPPED_FILES.test(name)) return null;
  if (/\.json$/i.test(name)) return 'json';
  if (/\.(?:js|mjs|cjs)$/i.test(name)) return 'js';
  if (/\.html?$/i.test(name)) return 'html';
  if (/\.md$/i.test(name)) return 'markdown';
  return null;
}

function walk(root, relative = '') {
  const files = [];
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...walk(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function replaceIdentity(source, identity) {
  return source
    .replaceAll(CINDY_STORE_URL, storeUrl(identity))
    .replaceAll(CINDY_NATIVE_HOST, identity.nativeHost)
    .replaceAll(CINDY_DOWNLOAD_URL, identity.downloadUrl)
    .replaceAll(CINDY_NATIVE_ROOT, `'${identity.nativeRoot}','browser-native'`)
    .replace(CINDY_APP_LINK, `$1${identity.appScheme}://`);
}

function rewriteJson(file, update) {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  update(value);
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function copyIcons(extensionDirectory) {
  const icons = path.join(here, 'icons');
  const target = path.join(extensionDirectory, 'icons');
  for (const name of readdirSync(target)) {
    if (!existsSync(path.join(icons, name))) throw new Error(`No Banto icon for extension/icons/${name}`);
    cpSync(path.join(icons, name), path.join(target, name));
  }
  const brandIcon = path.join(extensionDirectory, 'brand-icon.js');
  const source = readFileSync(brandIcon, 'utf8');
  const data = 'data:image/png;base64,' + readFileSync(path.join(icons, 'mark-128.png')).toString('base64');
  const branded = source.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/, data);
  if (branded === source) throw new Error('extension/brand-icon.js no longer inlines its icon');
  writeFileSync(brandIcon, branded);
}

// Rewrites text and identity in every text file under root. Returns the
// relative paths it changed.
function brandTree(root, identity) {
  const changed = [];
  for (const relative of walk(root)) {
    if (!TEXT_FILES.test(relative)) continue;
    const file = path.join(root, relative);
    const source = readFileSync(file, 'utf8');
    const kind = kindOf(relative);
    let branded = kind ? brandEntry(relative, source, [], brandBrowserText, kind) : source;
    branded = replaceIdentity(branded, identity);
    if (branded === source) continue;
    writeFileSync(file, branded);
    changed.push(relative);
  }
  return changed;
}

export function assertNoCindyIdentity(root) {
  const leftovers = [];
  for (const relative of walk(root)) {
    if (!TEXT_FILES.test(relative)) continue;
    const source = readFileSync(path.join(root, relative), 'utf8');
    for (const marker of [CINDY_NATIVE_HOST, CINDY_DOWNLOAD_URL, CINDY_NATIVE_ROOT, ...CINDY_EXTENSION_IDS]) {
      if (source.includes(marker)) leftovers.push(`${relative}: ${marker}`);
    }
    if (new RegExp(CINDY_APP_LINK.source).test(source)) leftovers.push(`${relative}: cindy://`);
  }
  if (leftovers.length) throw new Error('Cindy browser identity left after branding:\n' + leftovers.join('\n'));
}

// extensionDirectory: an unpacked extension (my-browser/extension or a store
// build of it). developmentKey keeps the manifest key, which fixes the ID of a
// hand-loaded copy; store uploads must not carry one.
export function brandBrowserExtension(extensionDirectory, identity, { developmentKey }) {
  brandTree(extensionDirectory, identity);
  rewriteJson(path.join(extensionDirectory, 'manifest.json'), (manifest) => {
    if (developmentKey) manifest.key = identity.developmentKey;
    else delete manifest.key;
  });
  copyIcons(extensionDirectory);
  assertNoCindyIdentity(extensionDirectory);
}

const MANUAL_INSTALL_SETTINGS = {
  installFlow: [
    'Banto’s browser extension is not in the browser stores yet, so it is loaded by hand once. After that it connects automatically while Banto Chrome is enabled.',
    'Banto 浏览器扩展尚未上架浏览器商店，需要手动加载一次；之后只要 Banto Chrome 保持启用就会自动连接。',
  ],
  storeStep1: [
    'In “Load the extension manually” below, choose your browser and click “Open local setup”. The extensions page opens and the extension folder is shown.',
    '在下方「手动加载扩展」中选择浏览器，点「打开本地安装向导」，会打开扩展管理页并显示扩展文件夹。',
  ],
  storeStep2: [
    'Turn on Developer mode, then drag the extension folder onto the page, or click “Load unpacked” and choose it. It connects automatically.',
    '打开「开发者模式」，把扩展文件夹拖到页面上，或点「加载已解压的扩展程序」选择它，随后会自动连接。',
  ],
  storeNote: [
    'Keep the folder where it is: the browser loads the extension from it, and plugin updates replace it in place.',
    '请保留该文件夹：浏览器从这里加载扩展，插件更新会原地替换它。',
  ],
  developer: ['Load the extension manually', '手动加载扩展'],
  developerWarning: [
    'Choose your browser to open its extensions page and show the extension folder.',
    '选择浏览器后打开扩展管理页，并显示扩展文件夹。',
  ],
  unsupportedIdentity: [
    'Unsupported extension. Remove it and load the Banto extension from this plugin folder (steps below).',
    '不支持此扩展。请移除它，改为从本插件的文件夹加载 Banto 扩展（步骤见下方）。',
  ],
  updateHint: [
    'After Banto Chrome updates, click Reload on the Banto extension in the extensions page. Keep only one copy loaded.',
    'Banto Chrome 更新后，在扩展管理页点 Banto 扩展的「重新加载」。只保留一个副本。',
  ],
};

const MANUAL_INSTALL_STEPS = 'Send the user to Banto Settings > Automation, choose My browser and click Install extension: it opens the browser extensions page, shows the extension folder and copies its path; the user turns on Developer mode and loads that folder.';

// Exact upstream sentences, rewritten before branding. Each must occur exactly
// once so an upstream wording change stops the build instead of shipping a
// store instruction that installs Cindy's extension.
const MANUAL_INSTALL_REWRITES = [
  ['main.js', /how_to_install:'(?:[^'\\]|\\.)*'/g, `how_to_install:'Banto Chrome is not in the browser stores yet; its extension is loaded by hand once. ${MANUAL_INSTALL_STEPS} The Banto Chrome plugin settings page has the same steps. Keep Banto Chrome enabled afterwards; the extension connects automatically. After a plugin update, reload the extension on the extensions page. If nativeBinding is unavailable, re-enable the plugin.'`],
  ['settings.html', '<details id="developer">', '<details id="developer" open>'],
  ['ghost.json', 'Use the official Chrome Web Store route; directory loading is the developer fallback included in this package.',
    'Banto Chrome is not in the browser stores yet: the extension is loaded by hand from this plugin folder; Banto Settings > Automation > Install extension shows the steps.'],
  ['locales/en.json', 'Use plugin settings to install/connect. A store page opening is not installation success. Chrome uses the official Chrome Web Store route; Edge uses the developer fallback until a published store route exists.',
    `Banto Chrome is not in the browser stores yet: the extension is loaded by hand from this plugin folder. ${MANUAL_INSTALL_STEPS}`],
  ['locales/zh-CN.json', '安装连接使用插件设置页；打开商店不代表安装成功。Chrome 使用官方 Chrome 网上应用店；Edge 在有正式商店入口前使用开发者备用路径。',
    'Banto Chrome 尚未上架浏览器商店，扩展需要从本插件的文件夹手动加载一次：请引导用户打开 Banto「设置 > 自动操作」，选「我的浏览器」后点「安装扩展」，按显示的步骤打开开发者模式并加载该文件夹。'],
  ['extension/ui.js', 'Unsupported extensions must be replaced with the Chrome Web Store version.',
    'Unsupported extensions must be removed; load the Banto extension from the Banto Chrome plugin folder instead.'],
  ['extension/ui.js', '不支持的扩展请换成 Chrome 网上应用店版本。', '不支持的扩展请移除，改为从 Banto Chrome 插件文件夹加载 Banto 扩展。'],
  ['manual/browser/MANUAL.md', /^Plugin settings uses the published Chrome Web Store listing as the normal Chrome installation route\..*$/gm,
    `Banto Chrome is not in the browser stores yet, so the extension is loaded by hand once from this plugin's own extension folder. ${MANUAL_INSTALL_STEPS} The plugin settings page has the same steps under Load the extension manually. Keep Banto running with Banto Chrome enabled and the extension connects automatically; status checks the real connection. After a plugin update, reload the extension on the extensions page.`],
  ['manual/browser/MANUAL.md', 'install Cindy from the official Chrome Web Store instead of waiting', 'load the Banto extension from this plugin folder instead of waiting'],
];

function rewriteExactly(file, find, replacement) {
  const source = readFileSync(file, 'utf8');
  const count = typeof find === 'string' ? source.split(find).length - 1 : (source.match(find) ?? []).length;
  if (count !== 1) throw new Error(`${file}: expected one match of ${find}, found ${count}`);
  writeFileSync(file, typeof find === 'string' ? source.replace(find, () => replacement) : source.replace(find, () => replacement));
}

// Until a store listing exists the extension is installed from the plugin's
// own folder, so every install instruction aimed at the store is rewritten.
function applyManualInstallGuide(pluginDirectory) {
  const settings = path.join(pluginDirectory, 'settings.js');
  for (const [key, texts] of Object.entries(MANUAL_INSTALL_SETTINGS)) {
    const source = readFileSync(settings, 'utf8');
    const pattern = new RegExp(`\\b${key}:'(?:[^'\\\\]|\\\\.)*'`, 'g');
    const found = source.match(pattern) ?? [];
    if (found.length !== texts.length) throw new Error(`settings.js: expected ${texts.length} ${key} strings, found ${found.length}`);
    let index = 0;
    writeFileSync(settings, source.replace(pattern, () => `${key}:'${texts[index++]}'`));
  }
  for (const [relative, find, replacement] of MANUAL_INSTALL_REWRITES) {
    rewriteExactly(path.join(pluginDirectory, relative), find, replacement);
  }
}

// pluginDirectory: an extracted my-browser plugin package.
export function brandBrowserPlugin(pluginDirectory, identity) {
  if (!identity.chrome.storeUrl) applyManualInstallGuide(pluginDirectory);
  brandTree(pluginDirectory, identity);
  rewriteJson(path.join(pluginDirectory, 'ghost.json'), (manifest) => {
    manifest.browserExtension.extensionIds = allowedExtensionIds(identity);
    manifest.browserExtension.nativeHost.name = identity.nativeHost;
  });
  rewriteJson(path.join(pluginDirectory, 'distribution.json'), (distribution) => {
    distribution.chrome = { ...identity.chrome };
    distribution.edge = { ...identity.edge };
  });
  rewriteJson(path.join(pluginDirectory, 'extension/manifest.json'), (manifest) => {
    manifest.key = identity.developmentKey;
  });
  copyIcons(path.join(pluginDirectory, 'extension'));
  cpSync(path.join(here, 'icons/plugin.png'), path.join(pluginDirectory, 'assets/icon.png'));
  assertNoCindyIdentity(pluginDirectory);
}

// Builds the store upload ZIP with the upstream builder, then brands it.
export function buildStorePackage(browser, output, identity, { development = false } = {}) {
  if (!['chrome', 'edge'].includes(browser)) throw new Error('Browser: chrome or edge.');
  if (!development) assertPublishable(identity);
  const stage = mkdtempSync(path.join(tmpdir(), 'banto-browser-store-'));
  try {
    execFileSync('node', ['scripts/build-my-browser.mjs', stage, browser], { cwd: repository, stdio: 'inherit' });
    const directory = path.join(stage, `${browser}-extension`);
    brandBrowserExtension(directory, identity, { developmentKey: development });
    const version = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8')).version;
    mkdirSync(output, { recursive: true });
    const zip = path.resolve(output, `banto-${browser}-${version}${development ? '-development' : ''}.zip`);
    rmSync(zip, { force: true });
    execFileSync('zip', ['-qrX', zip, '.'], { cwd: directory });
    return zip;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, browser, output] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  if (command !== 'store' || !browser || !output) {
    console.error('usage: browser.mjs store <chrome|edge> <output-directory> [--development]');
    process.exit(1);
  }
  console.log(buildStorePackage(browser, output, loadIdentity(), { development: process.argv.includes('--development') }));
}
