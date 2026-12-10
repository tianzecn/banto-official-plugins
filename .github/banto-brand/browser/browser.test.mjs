import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brandArchive } from '../brand.mjs';
import {
  allowedExtensionIds,
  assertNoCindyIdentity,
  assertPublishable,
  brandBrowserExtension,
  brandBrowserPlugin,
  brandBrowserText,
  extensionIdOfKey,
  loadIdentity,
} from './browser.mjs';

const repository = path.resolve(import.meta.dirname, '../../..');
const identity = loadIdentity();
const developmentId = extensionIdOfKey(identity.developmentKey);

function withCopy(run) {
  const directory = mkdtempSync(path.join(tmpdir(), 'banto-browser-test-'));
  try {
    const plugin = path.join(directory, 'my-browser');
    cpSync(path.join(repository, 'my-browser'), plugin, { recursive: true });
    return run(plugin, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('renames the extension and its tab group, and keeps Cindy release numbers and code names', () => {
  assert.equal(brandBrowserText('Cindy Chrome'), 'Banto Chrome');
  assert.equal(brandBrowserText('a red "Cindy automation" group'), 'a red "Banto automation" group');
  assert.equal(brandBrowserText('Cindy 自动操作'), 'Banto 自动操作');
  for (const kept of ['Cindy 0.1.140', 'CindyBrandIcon', 'X-Cindy-Clipboard', 'cindy-selection']) {
    assert.equal(brandBrowserText(kept), kept);
  }
});

test('the development key is Banto\'s own, not Cindy\'s', () => {
  assert.match(developmentId, /^[a-p]{32}$/);
  assert.ok(!['dmbhhhdijpeaibfeocdcjhfefkgpkeef', 'knfakggmjekikpoimajlfaklaghmmdnd'].includes(developmentId));
  assert.deepEqual(allowedExtensionIds(identity).at(-1), developmentId);
});

test('publishing a store build needs a store extension ID', () => {
  const unpublished = { ...identity, chrome: { extensionId: null, storeUrl: null }, edge: { extensionId: null, storeUrl: null } };
  assert.throws(() => assertPublishable(unpublished), /no Chrome Web Store or Edge Add-ons extension ID/);
  const published = { ...unpublished, edge: { extensionId: 'abcdefghijklmnopabcdefghijklmnop', storeUrl: 'https://microsoftedge.microsoft.com/addons/detail/x' } };
  assert.doesNotThrow(() => assertPublishable(published));
  assert.deepEqual(allowedExtensionIds(published), ['abcdefghijklmnopabcdefghijklmnop', developmentId]);
});

test('turns the real my-browser plugin into Banto Chrome', () => {
  withCopy((plugin) => {
    brandBrowserPlugin(plugin, identity);
    const ghost = JSON.parse(readFileSync(path.join(plugin, 'ghost.json'), 'utf8'));
    assert.equal(ghost.name, 'Banto Chrome');
    assert.deepEqual(ghost.browserExtension.extensionIds, allowedExtensionIds(identity));
    assert.equal(ghost.browserExtension.nativeHost.name, identity.nativeHost);
    const distribution = JSON.parse(readFileSync(path.join(plugin, 'distribution.json'), 'utf8'));
    assert.deepEqual(distribution.chrome, identity.chrome);
    assert.deepEqual(distribution.edge, identity.edge);
    const manifest = JSON.parse(readFileSync(path.join(plugin, 'extension/manifest.json'), 'utf8'));
    assert.equal(manifest.name, 'Banto');
    assert.equal(manifest.action.default_title, 'Banto');
    assert.equal(manifest.key, identity.developmentKey);
    const background = readFileSync(path.join(plugin, 'extension/background.js'), 'utf8');
    assert.ok(background.includes(`sendNativeMessage('${identity.nativeHost}'`));
    assert.ok(background.includes("'banto://session/'"));
    assert.ok(background.includes("'Banto 自动操作'"));
    assert.ok(readFileSync(path.join(plugin, 'node/native-binding.cjs'), 'utf8').includes("'Banto','browser-native'"));
    assert.ok(readFileSync(path.join(plugin, 'extension/reading-ui.js'), 'utf8').includes(identity.downloadUrl) ||
      readFileSync(path.join(plugin, 'extension/content.js'), 'utf8').includes(identity.downloadUrl));
    const icons = path.join(import.meta.dirname, 'icons');
    assert.deepEqual(readFileSync(path.join(plugin, 'extension/icons/mark-128.png')), readFileSync(path.join(icons, 'mark-128.png')));
    assert.deepEqual(readFileSync(path.join(plugin, 'assets/icon.png')), readFileSync(path.join(icons, 'plugin.png')));
    assert.ok(readFileSync(path.join(plugin, 'extension/brand-icon.js'), 'utf8')
      .includes(readFileSync(path.join(icons, 'mark-128.png')).toString('base64')));
  });
});

test('without a store listing, every install instruction points to loading the extension folder', () => {
  withCopy((plugin) => {
    brandBrowserPlugin(plugin, { ...identity, chrome: { extensionId: null, storeUrl: null } });
    const settings = readFileSync(path.join(plugin, 'settings.js'), 'utf8');
    const main = readFileSync(path.join(plugin, 'main.js'), 'utf8');
    const storeInstruction = /Chrome Web Store (?:route|listing|version)|from the official Chrome Web Store|官方 Chrome 网上应用店|网上应用店(?:版本|页面|安装)/;
    for (const relative of ['settings.js', 'settings.html', 'main.js', 'ghost.json', 'locales/en.json', 'locales/zh-CN.json', 'extension/ui.js', 'manual/browser/MANUAL.md']) {
      assert.doesNotMatch(readFileSync(path.join(plugin, relative), 'utf8'), storeInstruction, relative);
    }
    assert.match(settings, /storeStep2:'Turn on Developer mode/);
    assert.match(settings, /storeStep2:'打开「开发者模式」/);
    assert.match(main, /how_to_install:'Banto Chrome is not in the browser stores yet/);
    assert.match(readFileSync(path.join(plugin, 'settings.html'), 'utf8'), /<details id="developer" open>/);
    execFileSync('node', ['--check', path.join(plugin, 'settings.js')]);
    execFileSync('node', ['--check', path.join(plugin, 'main.js')]);
  });
});

test('with a store listing, the upstream store instructions stay', () => {
  withCopy((plugin) => {
    const storeUrl = 'https://chromewebstore.google.com/detail/banto/abcdefghijklmnopabcdefghijklmnop';
    brandBrowserPlugin(plugin, { ...identity, chrome: { extensionId: 'abcdefghijklmnopabcdefghijklmnop', storeUrl } });
    assert.match(readFileSync(path.join(plugin, 'settings.js'), 'utf8'), /storeStep1:'Click Install extension to open the official Chrome Web Store listing\.'/);
    assert.match(readFileSync(path.join(plugin, 'distribution.json'), 'utf8'), new RegExp(storeUrl));
  });
});

test('a store build carries no key, so the store assigns the ID', () => {
  withCopy((plugin) => {
    brandBrowserExtension(path.join(plugin, 'extension'), identity, { developmentKey: false });
    const manifest = JSON.parse(readFileSync(path.join(plugin, 'extension/manifest.json'), 'utf8'));
    assert.equal(manifest.key, undefined);
    assert.equal(manifest.name, 'Banto');
  });
});

test('fails instead of shipping a half-converted plugin', () => {
  withCopy((plugin) => {
    brandBrowserPlugin(plugin, identity);
    writeFileSync(path.join(plugin, 'extension/new.js'), "chrome.runtime.connectNative('com.makecindy.browser');\n");
    assert.throws(() => assertNoCindyIdentity(plugin), /extension\/new\.js: com\.makecindy\.browser/);
    writeFileSync(path.join(plugin, 'extension/new.js'), "location.href = 'cindy://focus';\n");
    assert.throws(() => assertNoCindyIdentity(plugin), /extension\/new\.js: cindy:\/\//);
  });
});

test('brand.mjs brands a packaged my-browser archive, icons included', () => {
  withCopy((plugin, directory) => {
    const archive = path.join(directory, 'my-browser.cindy');
    execFileSync('zip', ['-qr', archive, '.', '-x', 'native-host/*'], { cwd: plugin });
    const result = brandArchive(archive);
    assert.ok(result.files > 20);
    const out = path.join(directory, 'out');
    mkdirSync(out);
    execFileSync('unzip', ['-q', archive, '-d', out]);
    assert.equal(JSON.parse(readFileSync(path.join(out, 'ghost.json'), 'utf8')).browserExtension.nativeHost.name, identity.nativeHost);
    assert.deepEqual(
      readFileSync(path.join(out, 'extension/icons/action-light-16.png')),
      readFileSync(path.join(import.meta.dirname, 'icons/action-light-16.png')),
    );
  });
});
