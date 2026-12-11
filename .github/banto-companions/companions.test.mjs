import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { allProblems, changedSince, packageCompanion, packageTeam } from './companions.mjs';

const COMMIT = 'a'.repeat(40);
const SKILLS = {
  skills: {
    'open-skill': {
      repository: 'author/skills', path: 'skills/open-skill', commit: COMMIT, version: '1.0.0',
      license: 'MIT', categories: ['development'], author: 'Author',
    },
  },
};
const PLUGINS = new Set(['cindy-web-search']);
const listing = {
  'zh-CN': { name: '报价助手', summary: '帮你算报价' },
  'zh-TW': { name: '報價助手', summary: '幫你算報價' },
  en: { name: 'Quote Helper', summary: 'Works out quotes' },
};

function write(file, content, executable = false) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (executable) chmodSync(file, 0o755);
}

function companion(root, slug, overrides = {}, template = {}) {
  const directory = path.join(root, 'companions', slug);
  write(path.join(directory, 'companion.json'), JSON.stringify({
    schemaVersion: 1, kind: 'companion', slug, version: '1.0.0', categories: ['business'], listing, changeNote: '首次上架。',
    plugins: ['cindy-web-search'], openSkills: ['open-skill'],
    template: {
      name: '报价助手', description: '帮你算报价', avatar: '🧾',
      welcome: { message: '我能帮你算报价。', prompts: [{ title: '算一单', prompt: '帮我算这单：【数量】' }] },
      skills: [{ slug: 'quote' }, { slug: 'open-skill' }],
      ...template,
    },
    ...overrides,
  }, null, 2));
  write(path.join(directory, 'IDENTITY.md'), '你是报价助手。');
  write(path.join(directory, 'RULES.md'), '- 先确认数量。');
  write(path.join(directory, 'skills/quote/SKILL.md'), '---\nname: quote\ndescription: 计算报价\n---\n运行 scripts/calc.py。\n');
  write(path.join(directory, 'skills/quote/scripts/calc.py'), 'print("quote")\n', true);
  return directory;
}

function team(root, slug, members) {
  const directory = path.join(root, 'companion-teams', slug);
  write(path.join(directory, 'team.json'), JSON.stringify({
    schemaVersion: 1, kind: 'team', slug, version: '1.0.0', categories: ['content'], listing, changeNote: '首次上架。',
    members, group: { name: '报价组' }, files: ['分工说明.md'],
  }, null, 2));
  write(path.join(directory, 'files/分工说明.md'), '# 分工说明\n');
  return directory;
}

function openSkill(_slug, zip) {
  const stage = mkdtempSync(path.join(tmpdir(), 'open-skill-'));
  write(path.join(stage, 'SKILL.md'), '---\nname: open-skill\ndescription: Open\n---\n');
  write(path.join(stage, 'LICENSE'), 'MIT License\n');
  execFileSync('zip', ['-q', '-X', '-D', path.resolve(zip), 'SKILL.md', 'LICENSE'], { cwd: stage });
  rmSync(stage, { recursive: true, force: true });
}

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
function unzipList(zip) {
  const bytes = readFileSync(zip);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = bytes.readUInt16LE(end + 10);
  const names = [];
  for (let at = bytes.readUInt32LE(end + 16), index = 0; index < count; index++) {
    const nameLength = bytes.readUInt16LE(at + 28);
    names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'));
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return names.sort();
}
const options = (root) => ({ root, skills: SKILLS, pluginIds: PLUGINS });

test('accepts companions and teams and names every problem', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'companions-'));
  try {
    companion(root, 'quote-helper');
    companion(root, 'second-helper');
    team(root, 'quote-team', ['quote-helper', 'second-helper']);
    assert.deepEqual(allProblems(options(root)), []);

    companion(root, 'wrong-slug', { slug: 'other' });
    companion(root, 'extra-field', { icon: 'x.png' });
    companion(root, 'bad-avatar', {}, { avatar: 'https://example.com/a.png' });
    companion(root, 'identity-in-json', {}, { identity: '写在 JSON 里' });
    companion(root, 'unknown-open', { openSkills: ['nowhere'] }, { skills: [{ slug: 'quote' }, { slug: 'nowhere' }] });
    companion(root, 'unlisted-own', {}, { skills: [{ slug: 'open-skill' }] });
    companion(root, 'unknown-plugin', { plugins: ['not-official'] });
    write(path.join(companion(root, 'stray-file'), 'notes.txt'), 'x');
    team(root, 'missing-member', ['quote-helper', 'nobody']);
    rmSync(path.join(team(root, 'missing-file', ['quote-helper', 'second-helper']), 'files/分工说明.md'));
    const problems = allProblems(options(root)).join('\n');
    for (const expected of [
      'companions/wrong-slug.slug: must be the directory name',
      'companions/extra-field: unknown field icon',
      'companions/bad-avatar.template.avatar',
      'companions/identity-in-json.template: unknown field identity',
      'companions/unknown-open.openSkills: nowhere is not in skills.json',
      'companions/unlisted-own/skills/quote: not listed in template.skills',
      'companions/unknown-plugin.plugins: not-official is not an official plugin',
      'companions/stray-file/notes.txt: does not belong in a companion',
      'companion-teams/missing-member.members: nobody is not a companion',
      'companion-teams/missing-file/files/分工说明.md: listed in team.json but missing',
    ]) {
      assert.ok(problems.includes(expected), `expected "${expected}" in:\n${problems}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('packages a companion with its open-source skills credited, always to the same bytes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'companions-'));
  const out = mkdtempSync(path.join(tmpdir(), 'companions-out-'));
  try {
    companion(root, 'quote-helper');
    const first = path.join(out, 'first.zip');
    const second = path.join(out, 'second.zip');
    packageCompanion('quote-helper', first, { ...options(root), openSkill });
    packageCompanion('quote-helper', second, { ...options(root), openSkill });
    assert.equal(sha(first), sha(second));
    assert.deepEqual(unzipList(first), [
      'IDENTITY.md', 'RULES.md', 'companion.json',
      'skills/open-skill/LICENSE', 'skills/open-skill/SKILL.md',
      'skills/quote/SKILL.md', 'skills/quote/scripts/calc.py',
    ]);
    const manifest = JSON.parse(execFileSync('unzip', ['-p', first, 'companion.json'], { encoding: 'utf8' }));
    assert.equal(manifest.openSkills, undefined);
    assert.deepEqual(manifest.credits, [{ skill: 'open-skill', repository: 'author/skills', path: 'skills/open-skill', commit: COMMIT, license: 'MIT', author: 'Author' }]);
    const modes = execFileSync('zipinfo', [first, 'skills/quote/scripts/calc.py', 'skills/quote/SKILL.md'], { encoding: 'utf8' });
    assert.match(modes, /-rwxr-xr-x.*calc\.py/);
    assert.match(modes, /-rw-r--r--.*SKILL\.md/);

    team(root, 'quote-team', ['quote-helper', 'quote-helper-2']);
    companion(root, 'quote-helper-2');
    const teamZip = path.join(out, 'team.zip');
    packageTeam('quote-team', teamZip, { root });
    assert.deepEqual(unzipList(teamZip), ['files/分工说明.md', 'team.json']);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('publishes only what a push changed, and refuses changed content whose version stayed the published one', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'companions-git-'));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const commit = (message) => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const bump = (file, version) => {
    const manifest = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    write(path.join(root, file), JSON.stringify({ ...manifest, version }));
  };
  try {
    git('init', '-q');
    write(path.join(root, 'skills.json'), JSON.stringify(SKILLS));
    companion(root, 'quote-helper');
    companion(root, 'second-helper', { openSkills: [] }, { skills: [{ slug: 'quote' }] });
    team(root, 'quote-team', ['quote-helper', 'second-helper']);
    const base = commit('base');

    assert.deepEqual(changedSince('0'.repeat(40), base, root),
      { companions: ['quote-helper', 'second-helper'], teams: ['quote-team'], unbumped: [] });
    write(path.join(root, 'companions/second-helper/IDENTITY.md'), '你是第二个助手。');
    const identity = commit('identity');
    assert.deepEqual(changedSince(base, identity, root),
      { companions: ['second-helper'], teams: [], unbumped: ['companions/second-helper/companion.json'] });
    bump('companions/second-helper/companion.json', '1.0.1');
    const bumped = commit('bump');
    assert.deepEqual(changedSince(base, bumped, root), { companions: ['second-helper'], teams: [], unbumped: [] });

    const skills = structuredClone(SKILLS);
    skills.skills['open-skill'].commit = 'b'.repeat(40);
    write(path.join(root, 'skills.json'), JSON.stringify(skills));
    const pinned = commit('pin');
    assert.deepEqual(changedSince(bumped, pinned, root),
      { companions: ['quote-helper'], teams: [], unbumped: ['companions/quote-helper/companion.json'] });

    write(path.join(root, 'companion-teams/quote-team/files/分工说明.md'), '# 新的分工\n');
    bump('companion-teams/quote-team/team.json', '1.0.1');
    const notes = commit('notes');
    assert.deepEqual(changedSince(pinned, notes, root), { companions: [], teams: ['quote-team'], unbumped: [] });

    git('mv', 'companions/second-helper/skills/quote', 'companions/quote-helper/skills/quote-moved');
    const moved = commit('move');
    assert.deepEqual(changedSince(notes, moved, root).companions, ['quote-helper', 'second-helper']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a community entry carries its source into the package, and a malformed source is refused', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'banto-companions-source-'));
  try {
    const source = { repository: 'tianzecn/agency-agents-zh', path: 'marketing/marketing-writer.md', commit: COMMIT, license: 'MIT', author: 'Michael Sitarzewski, jnMetaCode' };
    companion(root, 'agency-writer', { plugins: [], openSkills: [], source }, { skills: [{ slug: 'quote' }] });
    companion(root, 'agency-editor', { plugins: [], openSkills: [], source: { ...source, commit: 'main' } }, { skills: [{ slug: 'quote' }] });
    const problems = allProblems({ root, skills: SKILLS, pluginIds: PLUGINS });
    assert.deepEqual(problems, ['companions/agency-editor.source: a community entry needs its repository, path, commit, license and author']);
    const zip = path.join(root, 'writer.zip');
    packageCompanion('agency-writer', zip, { root, skills: SKILLS, pluginIds: PLUGINS, openSkill });
    const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'companion.json'], { encoding: 'utf8' }));
    assert.deepEqual(manifest.source, source);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
