import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { convertRole, digestOf, plan, splitBody, summaryOf, versionEntries } from './convert.mjs';

const credit = { repository: 'tianzecn/agency-agents-zh', license: 'MIT', author: 'Michael Sitarzewski, jnMetaCode' };
const emptyLock = () => ({ ...credit, commit: null, items: {} });
const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);

const role = (name, description, body = `# ${name}\n\n你是${name}。\n`, emoji = '🧭') =>
  `---\nname: ${name}\ndescription: ${description}\nemoji: ${emoji}\ncolor: blue\n---\n\n${body}`;

function companion(file, text = role('写手', '擅长写种草笔记的内容专家。'), categories = ['content']) {
  return convertRole(file, text, { categories, english: undefined, credit });
}

describe('summaryOf', () => {
  test('keeps a short text and flattens its whitespace', () => {
    assert.equal(summaryOf('写稿\n  改稿'), '写稿 改稿');
  });

  test('cuts after the last full sentence that fits', () => {
    assert.equal(summaryOf(`${'甲'.repeat(30)}。${'乙'.repeat(30)}。${'丙'.repeat(30)}`, 70), `${'甲'.repeat(30)}。${'乙'.repeat(30)}。`);
  });

  test('ends with an ellipsis when no sentence fits', () => {
    assert.equal(summaryOf('甲'.repeat(80), 50), `${'甲'.repeat(49)}…`);
  });

  test('never cuts a character in half', () => {
    assert.equal(summaryOf('😀'.repeat(30), 50), `${'😀'.repeat(24)}…`);
  });
});

describe('splitBody', () => {
  test('keeps a body that fits as the identity alone', () => {
    assert.deepEqual(splitBody('# 角色\n短\n', 100), ['# 角色\n短\n']);
  });

  test('splits at the last level-two heading that leaves both parts within the limit, never inside a code block', () => {
    const body = `# 角色\n${'甲'.repeat(20)}\n## 规则\n${'乙'.repeat(20)}\n\`\`\`\n## 不是标题\n\`\`\`\n## 流程\n${'丙'.repeat(18)}\n`;
    const [identity, rules] = splitBody(body, 68);
    assert.equal(identity, `# 角色\n${'甲'.repeat(20)}\n`);
    assert.ok(rules.startsWith('## 规则\n'));
    assert.equal(identity.length + rules.length, body.length);
  });

  test('falls back to a level-three heading, then a blank line', () => {
    assert.deepEqual(splitBody(`# 角色\n${'甲'.repeat(30)}\n### 细节\n${'乙'.repeat(30)}\n`, 50), [`# 角色\n${'甲'.repeat(30)}\n`, `### 细节\n${'乙'.repeat(30)}\n`]);
    assert.deepEqual(splitBody(`# 角色\n${'甲'.repeat(30)}\n\n${'乙'.repeat(30)}\n`, 50), [`# 角色\n${'甲'.repeat(30)}\n`, `${'乙'.repeat(30)}\n`]);
  });

  test('is null when no split fits', () => {
    assert.equal(splitBody(`# 角色\n${'甲'.repeat(80)}\n## 规则\n短\n`, 50), null);
  });
});

describe('convertRole', () => {
  test('turns the frontmatter into the listing and template and credits the fork', () => {
    const entry = companion('marketing/marketing-writer.md');
    assert.equal(entry.manifest.slug, 'agency-marketing-writer');
    assert.deepEqual(entry.manifest.listing, {
      'zh-CN': { name: '写手', summary: '擅长写种草笔记的内容专家。' },
      'zh-TW': { name: '寫手', summary: '擅長寫種草筆記的內容專家。' },
      en: { name: '写手', summary: '擅长写种草笔记的内容专家。' },
    });
    assert.deepEqual(entry.manifest.template, { name: '写手', description: '擅长写种草笔记的内容专家。', avatar: '🧭', skills: [] });
    assert.deepEqual(entry.manifest.source, { ...credit, path: 'marketing/marketing-writer.md' });
    assert.deepEqual(entry.files, { 'IDENTITY.md': '# 写手\n\n你是写手。\n' });
  });

  test('uses the English listing and the category avatar when the emoji is not one', () => {
    const english = { name: 'Writer', summary: 'Writes notes.' };
    const entry = convertRole('marketing/marketing-writer.md', role('写手', '写笔记。', undefined, 'pen'), { categories: ['finance'], english, credit });
    assert.deepEqual(entry.manifest.listing.en, english);
    assert.equal(entry.manifest.template.avatar, '💰');
  });

  test('skips a role whose body does not fit even when split', () => {
    const entry = companion('engineering/engineering-huge.md', role('巨型', '太长。', `# 巨型\n${'甲'.repeat(13000)}\n## 规则\n${'乙'.repeat(13000)}\n`));
    assert.match(entry.skip, /拆成两段后仍超过 12000 字/);
  });
});

describe('versionEntries', () => {
  const converted = () => ({ companions: [companion('marketing/marketing-writer.md')], teams: [] });
  const origin = () => ({ commit: HEAD, subject: '初版' });

  test('lists a new entry at 1.0.0 with the commit that last changed it', () => {
    const result = versionEntries(converted(), emptyLock(), NEXT, { origin });
    assert.deepEqual(result.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.0' }]);
    assert.equal(result.lock.commit, NEXT);
    assert.equal(result.lock.items['agency-marketing-writer'].commit, HEAD);
    assert.equal(result.lock.items['agency-marketing-writer'].changeNote, '首次上架，来自 tianzecn/agency-agents-zh。');
  });

  test('keeps an unchanged entry with its version, change note and source commit', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const entries = converted();
    const second = versionEntries(entries, first.lock, NEXT, { origin: () => assert.fail('an unchanged entry needs no commit') });
    assert.deepEqual(second.publish, []);
    assert.deepEqual(second.lock.items, first.lock.items);
    assert.equal(entries.companions[0].manifest.source.commit, HEAD);
    assert.equal(second.lock.commit, NEXT);
  });

  test('raises the patch version of a changed entry and names the commit that changed it', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const changed = { companions: [companion('marketing/marketing-writer.md', role('写手', '擅长写种草笔记和口播稿。'))], teams: [] };
    const seen = [];
    const second = versionEntries(changed, first.lock, NEXT, { origin: (where) => { seen.push(where); return { commit: NEXT, subject: '润色写手的开场白' }; } });
    assert.deepEqual(second.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.1' }]);
    assert.deepEqual(seen, ['marketing/marketing-writer.md']);
    assert.equal(second.lock.items['agency-marketing-writer'].changeNote, '同步 tianzecn/agency-agents-zh 的更新：润色写手的开场白');
    assert.equal(changed.companions[0].manifest.source.commit, NEXT);
  });

  test('names no commit when only the listing data changed', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const recategorized = { companions: [companion('marketing/marketing-writer.md', undefined, ['business'])], teams: [] };
    const second = versionEntries(recategorized, first.lock, NEXT, { origin });
    assert.equal(second.lock.items['agency-marketing-writer'].version, '1.0.1');
    assert.equal(second.lock.items['agency-marketing-writer'].changeNote, '同步 tianzecn/agency-agents-zh 的更新。');
  });

  test('takes a removed entry off the market once and lists it again at a higher version', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const removed = versionEntries({ companions: [], teams: [] }, first.lock, NEXT, { origin });
    assert.deepEqual(removed.delist, ['agency-marketing-writer']);
    assert.equal(removed.lock.items['agency-marketing-writer'].delisted, true);
    assert.deepEqual(versionEntries({ companions: [], teams: [] }, removed.lock, NEXT, { origin }).delist, []);
    const back = versionEntries(converted(), removed.lock, NEXT, { origin });
    assert.deepEqual(back.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.1' }]);
    assert.equal(back.lock.items['agency-marketing-writer'].delisted, undefined);
    assert.equal(back.lock.items['agency-marketing-writer'].changeNote, '同步 tianzecn/agency-agents-zh 的更新。');
  });

  test('publishes everything with all and reports slugs an official entry uses', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    assert.equal(versionEntries(converted(), first.lock, NEXT, { origin, all: true }).publish.length, 1);
    assert.deepEqual(versionEntries(converted(), emptyLock(), HEAD, { origin, reserved: new Set(['agency-marketing-writer']) }).conflicts, ['agency-marketing-writer']);
  });

  test('marks what it sends as pending in the reserved lock only', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    assert.equal(first.reserved.items['agency-marketing-writer'].pending, true);
    assert.equal(first.lock.items['agency-marketing-writer'].pending, undefined);
    const quiet = versionEntries(converted(), first.lock, NEXT, { origin });
    assert.deepEqual(quiet.reserved, quiet.lock);
  });

  test('sends a pending entry again as it was, and moves a pending entry the fork changed past the reserved version', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const retried = versionEntries(converted(), first.reserved, NEXT, { origin: () => assert.fail('an unchanged entry needs no commit') });
    assert.deepEqual(retried.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.0' }]);
    assert.deepEqual(retried.lock.items, first.lock.items);
    const changed = { companions: [companion('marketing/marketing-writer.md', role('写手', '也写口播稿的内容专家。'))], teams: [] };
    const moved = versionEntries(changed, first.reserved, NEXT, { origin: () => ({ commit: NEXT, subject: '写口播稿' }) });
    assert.deepEqual(moved.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.1' }]);
  });

  test('takes an entry off the market again while its removal is pending', () => {
    const first = versionEntries(converted(), emptyLock(), HEAD, { origin });
    const removed = versionEntries({ companions: [], teams: [] }, first.lock, NEXT, { origin });
    assert.equal(removed.reserved.items['agency-marketing-writer'].pending, true);
    const retried = versionEntries({ companions: [], teams: [] }, removed.reserved, NEXT, { origin });
    assert.deepEqual(retried.delist, ['agency-marketing-writer']);
    assert.deepEqual(retried.lock.items, removed.lock.items);
  });

  test('digests the content without the version, change note or source commit', () => {
    const entry = companion('marketing/marketing-writer.md');
    const versioned = { ...entry, manifest: { ...entry.manifest, version: '9.9.9', changeNote: '改', source: { ...entry.manifest.source, commit: NEXT } } };
    assert.equal(digestOf(versioned), digestOf(entry));
  });
});

describe('plan', () => {
  let work;
  let fork;

  const git = (...args) => execFileSync('git', ['-C', fork, ...args], { encoding: 'utf8' });
  function write(file, text) {
    mkdirSync(path.dirname(path.join(fork, file)), { recursive: true });
    writeFileSync(path.join(fork, file), text);
  }
  function commit(message) {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
  }
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), 'banto-convert-test-'));
    fork = path.join(work, 'fork');
    mkdirSync(fork);
    git('init', '-q', '-b', 'main');
    write('marketing/marketing-writer.md', role('写手', '擅长写种草笔记的内容专家。'));
    write('marketing/marketing-editor.md', role('编辑', '把关每一篇稿子的编辑。', undefined, '📝'));
    write('marketing/README.md', '# 营销\n');
    write('.github/banto/catalog.json', json({ schemaVersion: 1, directories: { marketing: ['content'] }, files: {}, exclude: {} }));
    write('.github/banto/listings.json', json({ 'marketing/marketing-writer.md': { name: 'Writer', summary: 'Writes notes.' } }));
    write('.github/banto/teams/content-team/team.json', json({
      name: '内容团',
      summary: '写手和编辑一起出稿。',
      en: { name: 'Content Team', summary: 'A writer and an editor.' },
      categories: ['content'],
      group: '内容团',
      members: ['marketing/marketing-writer.md', 'marketing/marketing-editor.md'],
      files: ['分工说明.md'],
    }));
    write('.github/banto/teams/content-team/files/分工说明.md', '# 分工\n');
    commit('初版');
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  test('packages the fork, then only what a later commit changed, and takes off what it removed', () => {
    const out = path.join(work, 'out');
    const first = plan(out, { url: `file://${fork}`, lock: emptyLock() });
    assert.deepEqual(first.publish.map((item) => `${item.kind} ${item.slug} ${item.version}`), [
      'companion agency-marketing-editor 1.0.0',
      'companion agency-marketing-writer 1.0.0',
      'team agency-content-team 1.0.0',
    ]);
    assert.deepEqual(first.warnings, ['marketing/marketing-editor.md: no English listing in .github/banto/listings.json; the Chinese one stands in']);
    for (const zip of ['companions/agency-marketing-editor.zip', 'companions/agency-marketing-writer.zip', 'teams/agency-content-team.zip']) {
      assert.ok(existsSync(path.join(out, zip)), zip);
    }
    const team = JSON.parse(execFileSync('unzip', ['-p', path.join(out, 'teams/agency-content-team.zip'), 'team.json'], { encoding: 'utf8' }));
    assert.deepEqual(team.members, ['agency-marketing-writer', 'agency-marketing-editor']);
    assert.equal(team.source.path, '.github/banto/teams/content-team');
    const packaged = JSON.parse(execFileSync('unzip', ['-p', path.join(out, 'companions/agency-marketing-writer.zip'), 'companion.json'], { encoding: 'utf8' }));
    assert.deepEqual(packaged.source, { ...credit, path: 'marketing/marketing-writer.md', commit: first.commit });
    const again = plan(path.join(work, 'again'), { url: `file://${fork}`, lock: first.lock, all: true });
    assert.equal(again.publish.length, 3);
    assert.ok(readFileSync(path.join(work, 'again/companions/agency-marketing-writer.zip')).equals(readFileSync(path.join(out, 'companions/agency-marketing-writer.zip'))));
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'lock.json'), 'utf8')), first.lock);

    write('marketing/marketing-writer.md', role('写手', '擅长写种草笔记和口播稿的内容专家。'));
    commit('写手也写口播稿');
    const secondOut = path.join(work, 'second');
    const second = plan(secondOut, { url: `file://${fork}`, lock: first.lock });
    assert.deepEqual(second.publish, [{ kind: 'companion', slug: 'agency-marketing-writer', version: '1.0.1' }]);
    assert.equal(second.lock.items['agency-marketing-writer'].changeNote, '同步 tianzecn/agency-agents-zh 的更新：写手也写口播稿');
    assert.equal(second.lock.items['agency-marketing-writer'].commit, second.commit);
    assert.equal(second.lock.items['agency-marketing-editor'].commit, first.commit);

    write('.github/banto/catalog.json', json({ schemaVersion: 1, directories: { marketing: ['content'] }, files: {}, exclude: { 'marketing/marketing-editor.md': '与官方伙伴重复' } }));
    commit('不再上架编辑');
    const third = plan(path.join(work, 'third'), { url: `file://${fork}`, lock: second.lock });
    assert.deepEqual(third.publish, []);
    assert.deepEqual(third.delist, ['agency-content-team', 'agency-marketing-editor']);
    assert.deepEqual(third.skipped, [{ path: '.github/banto/teams/content-team', reason: '成员没有上架：marketing/marketing-editor.md' }]);
  });

  test('leaves out a bad role or team and keeps a slug for the entry the lock gives it', () => {
    const out = path.join(work, 'out');
    const first = plan(out, { url: `file://${fork}`, lock: emptyLock() });
    write('sales/marketing-writer.md', role('另一个写手', '同名的另一个角色。'));
    write('marketing/content-team.md', role('冒名团', '和团同名的角色。'));
    write('marketing/Bad Name.md', role('坏名字', '文件名不合规的角色。'));
    write('marketing/marketing-empty.md', '---\nname: 空\ndescription: 没有正文。\n---\n\n');
    write('.github/banto/catalog.json', json({ schemaVersion: 1, directories: { marketing: ['content'], sales: ['business'] }, files: {}, exclude: {} }));
    write('.github/banto/teams/odd-team/team.json', json({ name: '怪团', summary: '文件名不对。', categories: ['content'], group: '怪团', members: [], files: ['../escape.md'] }));
    commit('上游加了几个有问题的角色');
    const second = plan(path.join(work, 'second'), { url: `file://${fork}`, lock: first.lock });
    assert.deepEqual(second.publish, []);
    assert.deepEqual(second.delist, []);
    assert.deepEqual(second.skipped.map((item) => item.path).sort(), [
      '.github/banto/teams/odd-team',
      'marketing/Bad Name.md',
      'marketing/content-team.md',
      'marketing/marketing-empty.md',
      'sales/marketing-writer.md',
    ]);
  });

  test('keeps a slug for its role while that role is skipped, and lets a moved role take it', () => {
    const first = plan(path.join(work, 'out'), { url: `file://${fork}`, lock: emptyLock() });
    write('marketing/marketing-writer.md', '---\nname: 写手\ndescription: 正文还没写。\n---\n\n');
    write('sales/marketing-writer.md', role('另一个写手', '同名的另一个角色。'));
    write('.github/banto/catalog.json', json({ schemaVersion: 1, directories: { marketing: ['content'], sales: ['business'] }, files: {}, exclude: {} }));
    commit('写手的正文被清空');
    const second = plan(path.join(work, 'second'), { url: `file://${fork}`, lock: first.lock });
    assert.ok(!second.publish.some((item) => item.slug === 'agency-marketing-writer'));
    assert.ok(second.skipped.some((item) => item.path === 'sales/marketing-writer.md'));
    rmSync(path.join(fork, 'marketing/marketing-writer.md'));
    commit('写手搬到销售');
    const third = plan(path.join(work, 'third'), { url: `file://${fork}`, lock: second.lock });
    assert.equal(third.lock.items['agency-marketing-writer'].path, 'sales/marketing-writer.md');
  });

  test('reads no directory through a symbolic link', () => {
    write('outside/marketing-secret.md', role('外部', '不该被读到的文件。'));
    symlinkSync(path.join(fork, 'outside'), path.join(fork, 'linked'));
    write('.github/banto/catalog.json', json({ schemaVersion: 1, directories: { marketing: ['content'], linked: ['content'] }, files: {}, exclude: {} }));
    commit('加一个目录链接');
    const first = plan(path.join(work, 'out'), { url: `file://${fork}`, lock: emptyLock() });
    assert.ok(!first.publish.some((item) => item.slug === 'agency-marketing-secret'));
    assert.deepEqual(first.skipped, [{ path: 'linked', reason: '不是普通目录' }]);
  });

  test('reads no role through a symbolic link', () => {
    write('outside/secret.md', role('外部', '不该被读到的文件。'));
    symlinkSync(path.join(fork, 'outside/secret.md'), path.join(fork, 'marketing/marketing-linked.md'));
    commit('加一个链接');
    const first = plan(path.join(work, 'out'), { url: `file://${fork}`, lock: emptyLock() });
    assert.ok(!first.publish.some((item) => item.slug === 'agency-marketing-linked'));
  });
});
