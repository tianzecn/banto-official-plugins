import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listProblems, packageCommunityPlugin } from './community.mjs';

const COMMIT = 'a'.repeat(40);

function entry(overrides = {}) {
  return { repository: 'author/plugin', path: 'plugin', commit: COMMIT, version: '1.2.0', license: 'MIT', ...overrides };
}

test('accepts pinned open-source plugins and names every problem', () => {
  assert.deepEqual(listProblems({ plugins: { 'smart-home': entry(), ledger: entry({ repository: 'lin/ledger', path: '' }) } }), []);
  assert.deepEqual(listProblems({ plugins: [] }), ['community-plugins.json must have a "plugins" object keyed by plugin id']);
  const problems = listProblems({
    plugins: {
      'cindy-art': entry({ path: 'art' }),
      Bad_Id: entry({ path: 'bad' }),
      unlicensed: entry({ path: 'x', license: 'NOASSERTION' }),
      moving: entry({ path: 'y', commit: 'main' }),
      outside: entry({ path: '../secrets' }),
      unpinned: entry({ path: 'z', version: '1.2' }),
      twice: entry({ path: 'art' }),
      extra: entry({ path: 'w', build: 'npm run build' }),
      host: entry({ path: 'v', repository: 'https://github.com/author/plugin' }),
      'xd-tool': entry({ path: 'u' }),
    },
  }, new Set(['cindy-art']));
  assert.deepEqual(problems, [
    'plugins.cindy-art: an official plugin already uses this id',
    'plugins.cindy-art: the id prefix is reserved for official plugins',
    'plugins.Bad_Id: not a valid plugin id',
    'plugins.unlicensed.license: NOASSERTION is not an allowed open-source license',
    'plugins.moving.commit: must be a full 40-character commit',
    'plugins.outside.path: must be a relative directory, or "" for the repository root',
    'plugins.unpinned.version: must be the x.y.z version in ghost.json at that commit',
    'plugins.twice: another entry packages the same directory',
    'plugins.extra: unknown field build',
    'plugins.host.repository: must be a GitHub <owner>/<name>',
    'plugins.xd-tool: the id prefix is reserved for official plugins',
  ]);
});

function makeRepository(base, repository, files, links = {}) {
  const directory = path.join(base, `${repository}.git`);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), content);
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(target, path.join(directory, name));
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=Author', '-c', 'user.email=author@example.com', 'commit', '-q', '-m', 'plugin');
  return git('rev-parse', 'HEAD');
}

function entries(archive) {
  return execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
}

test('packages the pinned directory as the desktop packer would, with the license', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'banto-community-test-'));
  const previous = process.env.BANTO_COMMUNITY_GIT_BASE;
  process.env.BANTO_COMMUNITY_GIT_BASE = `file://${work}/repos/`;
  try {
    const manifest = { schemaVersion: 3, id: 'smart-home', name: 'Smart Home', version: '1.2.0', entry: 'main.js', icon: 'assets/icon.png' };
    const commit = makeRepository(path.join(work, 'repos'), 'author/plugin', {
      LICENSE: 'MIT License\n',
      NOTICE: 'Smart Home\n',
      'README.md': '# Repository\n',
      'plugin/ghost.json': JSON.stringify(manifest),
      'plugin/main.js': 'export default {};\n',
      'plugin/assets/icon.png': 'png',
      'plugin/.env.example': 'TOKEN=\n',
      'plugin/node_modules/dep/index.js': 'module.exports = 1;\n',
      'plugin/old.cindy': 'zip',
      'plugin/docs/guide.md': '# Guide\n',
    }, { 'plugin/escape.txt': '../../README.md' });
    const list = { plugins: { 'smart-home': entry({ commit }) } };
    const output = path.join(work, 'smart-home.cindy');

    assert.equal(packageCommunityPlugin('smart-home', output, list).files, 6);
    assert.deepEqual(entries(output), ['LICENSE', 'NOTICE', 'assets/icon.png', 'docs/guide.md', 'ghost.json', 'main.js']);
    assert.equal(execFileSync('unzip', ['-p', output, 'ghost.json'], { encoding: 'utf8' }), JSON.stringify(manifest));

    assert.throws(() => packageCommunityPlugin('smart-home', output, { plugins: { 'smart-home': entry({ commit, version: '1.1.0' }) } }),
      /ghost.json version is 1.2.0, community-plugins.json says 1.1.0/);
    assert.throws(() => packageCommunityPlugin('other', output, { plugins: { other: entry({ commit }) } }), /ghost.json id is smart-home/);

    const own = makeRepository(path.join(work, 'repos'), 'lin/ledger', {
      'LICENSE.md': 'Apache License\n',
      'ghost.json': JSON.stringify({ ...manifest, id: 'ledger', icon: undefined }),
      'main.js': 'export default {};\n',
    });
    const ledger = path.join(work, 'ledger.cindy');
    packageCommunityPlugin('ledger', ledger, { plugins: { ledger: entry({ repository: 'lin/ledger', path: '', commit: own }) } });
    assert.deepEqual(entries(ledger), ['LICENSE.md', 'ghost.json', 'main.js']);

    const escaped = path.join(work, 'escaped.txt');
    const hostile = makeRepository(path.join(work, 'repos'), 'evil/plugin', {
      LICENSE: 'MIT License\n',
      'ghost.json': '{}',
      'plugin/ghost.json': JSON.stringify({ ...manifest, id: 'hostile', icon: undefined }),
      'plugin/main.js': 'export default {};\n',
      'plugin/-T': 'not an option\n',
      'plugin/--unzip-command=touch pwned #': 'not an option either\n',
    }, { 'plugin/LICENSE': escaped });
    const hostilePackage = path.join(work, 'hostile.cindy');
    packageCommunityPlugin('hostile', hostilePackage, { plugins: { hostile: entry({ repository: 'evil/plugin', commit: hostile }) } });
    assert.equal(existsSync(escaped), false);
    assert.deepEqual(entries(hostilePackage), ['--unzip-command=touch pwned #', '-T', 'LICENSE', 'ghost.json', 'main.js']);
    assert.equal(execFileSync('unzip', ['-p', hostilePackage, 'LICENSE'], { encoding: 'utf8' }), 'MIT License\n');

    const bare = makeRepository(path.join(work, 'repos'), 'nobody/bare', {
      'ghost.json': JSON.stringify({ ...manifest, id: 'bare', icon: undefined }),
      'main.js': 'export default {};\n',
    });
    assert.throws(() => packageCommunityPlugin('bare', path.join(work, 'bare.cindy'), {
      plugins: { bare: entry({ repository: 'nobody/bare', path: '', commit: bare }) },
    }), /has no license file/);
  } finally {
    if (previous === undefined) delete process.env.BANTO_COMMUNITY_GIT_BASE;
    else process.env.BANTO_COMMUNITY_GIT_BASE = previous;
    rmSync(work, { recursive: true, force: true });
  }
});
