import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bantoVersion, holds, loadPolicy, marketVersions, plan, provisioning } from './official.mjs';
import { mergeUpstream } from './upstream.mjs';

const root = path.resolve(import.meta.dirname, '../..');

function repository(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'banto-official-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  const commit = (files, message = 'change') => {
    for (const [file, content] of Object.entries(files)) {
      if (content === null) {
        rmSync(path.join(cwd, file));
        continue;
      }
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), typeof content === 'string' ? content : JSON.stringify(content));
    }
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { cwd, git, commit };
}

const policy = { defaultInstalls: ['mail'], blocked: { relay: 'uses a relay' }, links: ['cindy.app', 'cindy.app/'], reviewed: {} };

test('holds plugins that reach Cindy services nobody checked, and nothing else', (t) => {
  const { cwd, commit } = repository(t);
  commit({
    'mail/ghost.json': { id: 'mail', version: '1.0.0', homepage: 'https://cindy.app' },
    'mail/view.js': "open('cindy-ghost://cindy-mail/list'); require('./cindy.json')",
    'relay/ghost.json': { id: 'relay', version: '1.0.0' },
    'frozen/ghost.json': { id: 'frozen', version: '1.0.0' },
    'broker/ghost.json': { id: 'broker', version: '1.0.0', network: { secrets: [{ oauth: { tokenBroker: 'slack' } }] } },
    'hook/ghost.json': { id: 'hook', version: '1.0.0', network: { hosts: ['feishu-hook.cindy.app'] } },
    'joined/ghost.json': { id: 'joined', version: '1.0.0' },
    'joined/main.js': "fetch('https://' + name + '.cindy.app/token')",
    'worker/ghost.json': { id: 'worker', version: '1.0.0' },
    'worker/lib/main.js': "const api = 'https://Cindy-Auth.example.workers.dev/token';",
    'README.md': 'https://plugin.cindy.app',
    '.github/frozen-plugins.json': { plugins: { frozen: {} } },
  });
  const held = holds(cwd, policy);
  assert.equal(held.get('mail'), null);
  assert.deepEqual(held.get('relay'), { kind: 'blocked', reason: 'uses a relay' });
  assert.equal(held.get('frozen').kind, 'frozen');
  assert.deepEqual(held.get('broker').found, ['ghost.json: tokenBroker slack']);
  assert.deepEqual(held.get('hook').found, ['ghost.json: feishu-hook.cindy.app', 'ghost.json: host feishu-hook.cindy.app']);
  assert.deepEqual(held.get('joined').found, ['main.js: .cindy.app/token']);
  assert.deepEqual(held.get('worker').found, ['lib/main.js: cindy-auth.example.workers.dev/token']);
});

test('a website link does not cover other uses of the same host', (t) => {
  const { cwd, commit } = repository(t);
  const uses = {
    append: ["fetch('https://cindy.app' + '/api/oauth/token')", 'cindy.app…'],
    template: ['fetch(`https://cindy.app${path}`)', 'cindy.app…'],
    port: ["fetch('https://cindy.app:8443/oauth/token')", 'cindy.app:8443/oauth/token'],
    query: ["fetch('https://cindy.app/?refresh_token=' + token)", 'cindy.app/?refresh_token=…'],
    escaped: ['{"url":"https:\\/\\/cindy.app\\/api"}', 'cindy.app/api'],
    binary: ['\0\0https://auth.cindy.app/token\0', 'auth.cindy.app/token'],
  };
  commit(Object.fromEntries(Object.entries(uses).flatMap(([id, [text]]) => [[`${id}/ghost.json`, {}], [`${id}/file`, text]])));
  commit({ 'hosts/ghost.json': { network: { hosts: ['cindy-auth.workers.dev', 'cindy.app', 'example.com'] } } });
  const held = holds(cwd, policy);
  for (const [id, [, address]] of Object.entries(uses)) assert.deepEqual(held.get(id).found, [`file: ${address}`], id);
  assert.deepEqual(held.get('hosts').found, ['ghost.json: host cindy-auth.workers.dev', 'ghost.json: host cindy.app']);
});

test('a checked plugin is held again when it uses Cindy elsewhere or changes the checked file', (t) => {
  const { cwd, git, commit } = repository(t);
  commit({ 'hook/ghost.json': { network: { hosts: ['hook.cindy.app'] } }, 'hook/org.js': "ask('https://hook.cindy.app/discover')", 'hook/main.js': 'one' });
  const reviewed = {
    ...policy,
    reviewed: {
      hook: {
        mentions: { 'ghost.json': ['hook.cindy.app', 'host hook.cindy.app'], 'org.js': ['hook.cindy.app/discover'] },
        unchanged: { 'org.js': git('rev-parse', 'HEAD:hook/org.js') },
      },
    },
  };
  assert.equal(holds(cwd, reviewed).get('hook'), null);
  commit({ 'hook/main.js': 'two' });
  assert.equal(holds(cwd, reviewed).get('hook'), null);
  commit({ 'hook/main.js': "send('https://hook.cindy.app' + '/bot-credentials')" });
  assert.deepEqual(holds(cwd, reviewed).get('hook').found, ['main.js: hook.cindy.app…']);
  commit({ 'hook/main.js': 'three', 'hook/org.js': "ask('https://hook.cindy.app/discover', secret)" });
  assert.deepEqual(holds(cwd, reviewed).get('hook').found, ['org.js: changed since it was checked']);
});

test('versions move forward from what Banto last published', (t) => {
  const { cwd, commit } = repository(t);
  const base = commit({
    'mail/ghost.json': { version: '1.0.0' },
    'mail/main.js': 'one',
    'chat/ghost.json': { version: '2.0.0' },
    '.github/banto-brand/brand.mjs': 'brand',
  });
  const baseline = { commit: base, versions: { mail: '1.0.7', chat: '2.0.0' } };
  assert.equal(bantoVersion(cwd, 'mail', baseline), '1.0.7');
  commit({ 'mail/main.js': 'two', LICENSE: 'text' });
  assert.equal(bantoVersion(cwd, 'mail', baseline), '1.0.8');
  assert.equal(bantoVersion(cwd, 'chat', baseline), '2.0.0');
  commit({ 'mail/ghost.json': { version: '1.0.3' } });
  assert.equal(bantoVersion(cwd, 'mail', baseline), '1.0.9');
  commit({ 'mail/ghost.json': { version: '1.2.0' }, 'pet/ghost.json': { version: '0.3.0' } });
  assert.equal(bantoVersion(cwd, 'mail', baseline), '1.2.0');
  assert.equal(bantoVersion(cwd, 'pet', baseline), '0.3.0');
  commit({ '.github/banto-brand/brand.mjs': 'brand 2' });
  assert.deepEqual(['mail', 'chat', 'pet'].map((id) => bantoVersion(cwd, id, baseline)), ['1.2.1', '2.0.1', '0.3.1']);
});

test('publishes what a market lacks, including what an earlier run failed to publish', () => {
  const held = new Map([['mail', null], ['chat', null], ['pet', null], ['slack', { kind: 'blocked', reason: 'broker' }]]);
  const versions = new Map([['mail', '1.0.10'], ['chat', '2.0.0'], ['pet', '0.3.0'], ['slack', '1.0.0']]);
  const markets = [
    new Map([['mail', '1.0.9'], ['chat', '2.0.0'], ['old', '1.0.0']]),
    new Map([['mail', '1.0.10'], ['chat', '2.1.0']]),
  ];
  const result = plan({ versions, held, markets });
  assert.deepEqual(result.publish, [
    { directory: 'mail', version: '1.0.10', isNew: false },
    { directory: 'pet', version: '0.3.0', isNew: true },
  ]);
  assert.deepEqual(result.held, [{ id: 'slack', kind: 'blocked', reason: 'broker' }]);
  assert.deepEqual(result.removed, ['old']);
});

test('reads every page of a market and only its official plugins', async () => {
  const pages = [
    { plugins: [{ ghostId: 'mail', publisherKind: 'official', currentRelease: { version: '1.0.0' } }], nextCursor: 'next' },
    { plugins: [{ ghostId: 'notes', publisherKind: 'community', currentRelease: { version: '1.0.0' } }], nextCursor: null },
  ];
  const asked = [];
  const versions = await marketVersions('https://market.example', async (url) => {
    asked.push(url.searchParams.get('cursor'));
    return { ok: true, json: async () => pages[asked.length - 1] };
  });
  assert.deepEqual([...versions], [['mail', '1.0.0']]);
  assert.deepEqual(asked, [null, 'next']);
});

test("only Banto's own list is installed without asking", (t) => {
  const { cwd, commit } = repository(t);
  commit({
    'mail/ghost.json': {},
    'pet/ghost.json': {},
    'new/ghost.json': {},
    'provisioning.json': { ghosts: { mail: { audience: { emails: ['a@example.com'] }, tier: 'builtin' }, pet: { audience: 'all' } } },
  });
  assert.deepEqual(provisioning(cwd, policy), {
    ghosts: {
      mail: { audience: 'all', tier: 'builtin' },
      new: { audience: { emails: [] } },
      pet: { audience: { emails: [] } },
    },
  });
});

test("merges upstream over Banto's changes, without upstream's workflows", (t) => {
  const { cwd, git, commit } = repository(t);
  const record = '.github/banto-official/upstream.json';
  const first = commit({ 'mail/main.js': 'a\nb\nc\nd\ne\n', '.github/workflows/publish.yml': 'one', 'old/ghost.json': '{}' });
  git('checkout', '-q', '-b', 'upstream');
  const second = commit({
    'mail/main.js': 'a\nb\nc\nd\nupstream\n',
    'pet/ghost.json': '{}',
    'old/ghost.json': null,
    '.github/workflows/publish.yml': 'two',
    '.github/workflows/cron.yml': 'new',
  });
  git('checkout', '-q', 'main');
  const ours = commit({
    'mail/main.js': 'banto\nb\nc\nd\ne\n',
    '.github/workflows/banto.yml': 'banto',
    [record]: { repository: 'https://example.com/plugins.git', commit: first },
  });

  assert.deepEqual(mergeUpstream(cwd, first), { from: first, to: first, changed: false, conflicts: [] });
  assert.deepEqual(mergeUpstream(cwd, second), { from: first, to: second, changed: true, conflicts: [] });
  assert.equal(git('rev-parse', 'HEAD^@'), ours);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(readFileSync(path.join(cwd, 'mail/main.js'), 'utf8'), 'banto\nb\nc\nd\nupstream\n');
  assert.deepEqual(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n'), [
    record, '.github/workflows/banto.yml', '.github/workflows/publish.yml', 'mail/main.js', 'pet/ghost.json',
  ]);
  assert.equal(git('show', 'HEAD:.github/workflows/publish.yml'), 'one');
  assert.equal(JSON.parse(git('show', `HEAD:${record}`)).commit, second);
  assert.match(git('log', '-1', '--format=%B'), /compare\/.*\n\nSigned-off-by: Test <test@example\.com>$/);

  git('checkout', '-q', 'upstream');
  const third = commit({ 'mail/main.js': 'upstream\nb\nc\nd\nupstream\n' });
  git('checkout', '-q', 'main');
  const before = git('rev-parse', 'HEAD');
  assert.deepEqual(mergeUpstream(cwd, third), { from: second, to: third, changed: false, conflicts: ['mail/main.js'] });
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.throws(() => mergeUpstream(cwd, first), /rewrote its history/);
});

test('policy.json only names plugins once and keeps blocked ones out of the defaults', () => {
  const real = loadPolicy(root);
  const blocked = Object.keys(real.blocked);
  assert.equal(new Set(real.defaultInstalls).size, real.defaultInstalls.length);
  assert.deepEqual(blocked.filter((id) => real.defaultInstalls.includes(id) || Object.hasOwn(real.reviewed, id)), []);
});
