import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { brandArchive, brandHtml, brandMarkdown, brandScript, brandText, entryKind } from './brand.mjs';

test('brands the name as a word and keeps names that do not change with the brand', () => {
  assert.equal(brandText('Cindy AI search'), 'Banto AI search');
  assert.equal(brandText('由 Cindy 安全保存'), '由 Banto 安全保存');
  assert.equal(brandText('Cindyが安全に保存します'), 'Bantoが安全に保存します');
  assert.equal(brandText("Cindy's approval flow, Cindy’s"), "Banto's approval flow, Banto’s");
  assert.equal(brandText('restart Cindy.'), 'restart Banto.');
  for (const kept of [
    'X-Cindy-Clipboard',
    'TC-Chengxin-Cindy/1.0',
    'Cindy.exe',
    'native/Cindy Ping.app/Contents',
    'Cindy Chrome',
    'Cindy automation',
    'Cindy 0.1.68',
    'Cindy v0.1.68',
    'CindyHost',
    'searchCindy',
    'cindy-art',
    'CINDY_HOME',
  ]) {
    assert.equal(brandText(kept), kept);
  }
  assert.equal(brandText('Cindy Ping'), 'Banto Ping');
});

test('brands only string and template literals in scripts and JSON values', () => {
  const source = [
    '// Cindy comment',
    "const searchCindy = 'Cindy AI';",
    'const label = `Ask Cindy about ${name}, Cindy`;',
    "const headers = { 'X-Cindy-Clipboard': token, 'Cindy': 'Cindy' };",
    'const pattern = /Cindy/;',
  ].join('\n');
  assert.equal(
    brandScript(source),
    [
      '// Cindy comment',
      "const searchCindy = 'Banto AI';",
      'const label = `Ask Banto about ${name}, Banto`;',
      "const headers = { 'X-Cindy-Clipboard': token, 'Cindy': 'Banto' };",
      'const pattern = /Cindy/;',
    ].join('\n'),
  );
  assert.equal(
    brandScript('{\n  "Cindy": "Cindy",\n  "author": "Cindy",\n  "keywords": ["Cindy AI"]\n}\n'),
    '{\n  "Cindy": "Banto",\n  "author": "Banto",\n  "keywords": ["Banto AI"]\n}\n',
  );
});

test('brands HTML text, descriptive attributes and inline scripts', () => {
  const source = [
    '<!-- Cindy notes -->',
    '<section id="Cindy" class="Cindy" aria-label="Cindy abilities" title=\'Cindy\'>',
    '<p>Saved by Cindy</p>',
    '<style>.x::after { content: "Cindy"; }</style>',
    '<script src="Cindy.js"></script>',
    "<script>const text = 'Cindy'; // Cindy</script>",
    '</section>',
  ].join('\n');
  assert.equal(
    brandHtml(source),
    [
      '<!-- Cindy notes -->',
      '<section id="Cindy" class="Cindy" aria-label="Banto abilities" title=\'Banto\'>',
      '<p>Saved by Banto</p>',
      '<style>.x::after { content: "Cindy"; }</style>',
      '<script src="Cindy.js"></script>',
      "<script>const text = 'Banto'; // Cindy</script>",
      '</section>',
    ].join('\n'),
  );
});

test('brands Markdown prose and leaves code alone', () => {
  const source = ['# Cindy Plugin', 'Ask Cindy, or run `Cindy --help`.', '```js', "cindy.send('Cindy');", '```', 'Done in Cindy.'].join('\n');
  assert.equal(
    brandMarkdown(source),
    ['# Banto Plugin', 'Ask Banto, or run `Cindy --help`.', '```js', "cindy.send('Cindy');", '```', 'Done in Banto.'].join('\n'),
  );
});

test('touches only text resources outside third-party, native, build, test and legal files', () => {
  assert.equal(entryKind('ghost.json'), 'json');
  assert.equal(entryKind('locales/zh-CN.json'), 'json');
  assert.equal(entryKind('node/worker.cjs'), 'js');
  assert.equal(entryKind('settings.html'), 'html');
  assert.equal(entryKind('README.zh-CN.md'), 'markdown');
  for (const skipped of [
    'LICENSE',
    'NOTICE',
    'TRADEMARKS.md',
    'THIRD-PARTY-LICENSES.txt',
    'PLUGIN-NOTICE.txt',
    'package.json',
    'VERIFICATION.json',
    'vendor/lib.js',
    'extension/content.js',
    'native/helper.js',
    'scripts/stage.mjs',
    'source/app.js',
    'vendor-web.patch',
    'assets/icon.svg',
    'styles.css',
  ]) {
    assert.equal(entryKind(skipped), null, skipped);
  }
});

function makeArchive(directory, files) {
  const root = path.join(directory, 'plugin');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  const archive = path.join(directory, 'plugin.cindy');
  execFileSync('zip', ['-q', '-r', archive, '.'], { cwd: root });
  return archive;
}

function readEntry(archive, name) {
  return execFileSync('unzip', ['-p', archive, name]);
}

test('rewrites the branded entries of an archive and leaves the rest byte for byte', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'banto-brand-test-'));
  try {
    const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x43, 0x69, 0x6e, 0x64, 0x79]);
    const archive = makeArchive(directory, {
      'ghost.json': '{\n  "id": "cindy-art",\n  "author": "Cindy"\n}\n',
      'main.js': "throw new Error('请重启 Cindy');\n",
      LICENSE: 'Copyright Cindy\n',
      'vendor/lib.js': "export const name = 'Cindy';\n",
      'assets/icon.png': binary,
    });
    const before = readEntry(archive, 'vendor/lib.js');
    assert.deepEqual(brandArchive(archive), { files: 2, texts: 2 });
    assert.equal(readEntry(archive, 'ghost.json').toString(), '{\n  "id": "cindy-art",\n  "author": "Banto"\n}\n');
    assert.equal(readEntry(archive, 'main.js').toString(), "throw new Error('请重启 Banto');\n");
    assert.equal(readEntry(archive, 'LICENSE').toString(), 'Copyright Cindy\n');
    assert.deepEqual(readEntry(archive, 'vendor/lib.js'), before);
    assert.deepEqual(readEntry(archive, 'assets/icon.png'), binary);
    assert.equal(
      execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).split('\n').filter(Boolean).sort().join(','),
      'LICENSE,assets/,assets/icon.png,ghost.json,main.js,vendor/,vendor/lib.js',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('leaves the browser plugin unbranded', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'banto-brand-test-'));
  try {
    const archive = makeArchive(directory, {
      'ghost.json': '{\n  "id": "my-browser",\n  "name": "Cindy Chrome",\n  "author": "Cindy"\n}\n',
    });
    const before = readFileSync(archive);
    assert.deepEqual(brandArchive(archive), { files: 0, texts: 0 });
    assert.deepEqual(readFileSync(archive), before);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
