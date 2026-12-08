import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { frontmatter, packageSkill, skillProblems } from './skills.mjs';

const COMMIT = 'a'.repeat(40);
const SKILL_MD = '---\nname: demo\ndescription: "Does the demo: quoted, with a colon"\n---\n\n# Demo\n';

function entry(overrides = {}) {
  return {
    repository: 'author/skills', path: 'skills/demo', commit: COMMIT, version: '1.0.0',
    license: 'MIT', categories: ['development'], author: 'Author', ...overrides,
  };
}

test('accepts pinned open-source skills and names every problem', () => {
  assert.deepEqual(skillProblems({ skills: { demo: entry(), other: entry({ path: 'skills/.curated/other', categories: ['agents', 'security', 'creative'] }), root: entry({ repository: 'lin/root', path: '' }) } }), []);
  assert.deepEqual(skillProblems({ skills: [] }), ['skills.json must have a "skills" object keyed by skill slug']);
  const problems = skillProblems({
    skills: {
      Bad_Slug: entry({ path: 'a' }),
      'cindy-helper': entry({ path: 'b' }),
      extra: entry({ path: 'c', icon: 'x.png' }),
      host: entry({ path: 'd', repository: 'https://github.com/author/skills' }),
      outside: entry({ path: '../secrets' }),
      spaced: entry({ path: 'skills/my skill' }),
      moving: entry({ path: 'e', commit: 'main' }),
      unpinned: entry({ path: 'f', version: '1.0' }),
      unlicensed: entry({ path: 'g', license: 'NOASSERTION' }),
      uncategorized: entry({ path: 'h', categories: [] }),
      unknown: entry({ path: 'i', categories: ['games'] }),
      many: entry({ path: 'j', categories: ['agents', 'security', 'creative', 'finance'] }),
      twice: entry({ path: 'k', categories: ['agents', 'agents'] }),
      anonymous: entry({ path: 'l', author: ' ' }),
      copy: entry(),
      duplicate: entry(),
    },
  });
  assert.deepEqual(problems, [
    'skills.Bad_Slug: not a valid skill slug',
    "skills.cindy-helper: the slug prefix is reserved for the desktop's own skills",
    'skills.extra: unknown field icon',
    'skills.host.repository: must be a GitHub <owner>/<name>',
    'skills.outside.path: must be a relative directory of plain names, or "" for the repository root',
    'skills.spaced.path: must be a relative directory of plain names, or "" for the repository root',
    'skills.moving.commit: must be a full 40-character commit',
    'skills.unpinned.version: must be an x.y.z version',
    'skills.unlicensed.license: NOASSERTION is not an allowed open-source license',
    'skills.uncategorized.categories: must list one to three different categories of integrations, automation, research, development, productivity, communication, creative, knowledge, agents, operations, security, finance, lifestyle',
    'skills.unknown.categories: must list one to three different categories of integrations, automation, research, development, productivity, communication, creative, knowledge, agents, operations, security, finance, lifestyle',
    'skills.many.categories: must list one to three different categories of integrations, automation, research, development, productivity, communication, creative, knowledge, agents, operations, security, finance, lifestyle',
    'skills.twice.categories: must list one to three different categories of integrations, automation, research, development, productivity, communication, creative, knowledge, agents, operations, security, finance, lifestyle',
    'skills.anonymous.author: must be a display name of 1 to 100 characters',
    'skills.duplicate: another entry packages the same directory',
  ]);
});

test('reads the name and description from plain, quoted and block frontmatter', () => {
  assert.deepEqual(frontmatter(SKILL_MD), { name: 'demo', description: 'Does the demo: quoted, with a colon' });
  assert.deepEqual(frontmatter("---\nname: 'it''s'\ndescription: >\n  Folded\n  text\nmetadata:\n  name: nested\n---\n"), {
    name: "it's", description: 'Folded text', metadata: '',
  });
  assert.deepEqual(frontmatter('# No frontmatter\n'), {});
});

function makeRepository(base, repository, files, links = {}) {
  const directory = path.join(base, `${repository}.git`);
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) continue;
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), content);
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(target, path.join(directory, name));
  const git = (...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A', '--force');
  git('-c', 'user.name=Author', '-c', 'user.email=author@example.com', 'commit', '-q', '-m', 'skills');
  return git('rev-parse', 'HEAD');
}

function entries(archive) {
  return execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

test('packages the skill directory at the zip root, with the repository license', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'banto-skills-test-'));
  const previous = process.env.BANTO_COMMUNITY_GIT_BASE;
  process.env.BANTO_COMMUNITY_GIT_BASE = `file://${work}/repos/`;
  const repos = path.join(work, 'repos');
  try {
    const commit = makeRepository(repos, 'author/skills', {
      LICENSE: 'MIT License\n',
      NOTICE: 'Skills\n',
      'README.md': '# Repository\n',
      'skills/demo/SKILL.md': SKILL_MD,
      'skills/demo/scripts/run.py': 'print("demo")\n',
      'skills/demo/.env': 'TOKEN=secret\n',
      'skills/demo/.DS_Store': 'finder',
      'skills/demo/._SKILL.md': 'resource fork',
      'skills/demo/.cache/state.json': '{}',
      'skills/demo/node_modules/dep/index.js': 'module.exports = 1;\n',
      'skills/demo/-T': 'not an option\n',
      'skills/demo/--unzip-command=touch pwned #': 'not an option either\n',
    });
    const list = { skills: { demo: entry({ commit }) } };
    const output = path.join(work, 'demo.zip');

    assert.equal(packageSkill('demo', output, list).files, 6);
    assert.deepEqual(entries(output), ['--unzip-command=touch pwned #', '-T', 'LICENSE', 'NOTICE', 'SKILL.md', 'scripts/run.py']);
    assert.equal(execFileSync('unzip', ['-p', output, 'SKILL.md'], { encoding: 'utf8' }), SKILL_MD);
    assert.equal(execFileSync('unzip', ['-p', output, 'LICENSE'], { encoding: 'utf8' }), 'MIT License\n');
    assert.equal(existsSync(path.join(work, 'pwned')), false);

    const again = path.join(work, 'again.zip');
    packageSkill('demo', again, list);
    assert.equal(sha256(again), sha256(output));

    const own = makeRepository(repos, 'lin/root', {
      'LICENSE.txt': 'Apache License\n',
      'SKILL.md': SKILL_MD,
    });
    const root = path.join(work, 'root.zip');
    packageSkill('root', root, { skills: { root: entry({ repository: 'lin/root', path: '', commit: own }) } });
    assert.deepEqual(entries(root), ['LICENSE.txt', 'SKILL.md']);
  } finally {
    if (previous === undefined) delete process.env.BANTO_COMMUNITY_GIT_BASE;
    else process.env.BANTO_COMMUNITY_GIT_BASE = previous;
    rmSync(work, { recursive: true, force: true });
  }
});

test('refuses links, secrets, a missing description and a missing license', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'banto-skills-test-'));
  const previous = process.env.BANTO_COMMUNITY_GIT_BASE;
  process.env.BANTO_COMMUNITY_GIT_BASE = `file://${work}/repos/`;
  const repos = path.join(work, 'repos');
  const output = path.join(work, 'out.zip');
  const attempt = (repository, files, links) => {
    const commit = makeRepository(repos, repository, { LICENSE: 'MIT License\n', 'skill/SKILL.md': SKILL_MD, ...files }, links);
    return () => packageSkill('demo', output, { skills: { demo: entry({ repository, path: 'skill', commit }) } });
  };
  try {
    assert.throws(attempt('a/linked', {}, { 'skill/notes.md': '../LICENSE' }), /notes.md is a symbolic link/);
    assert.throws(attempt('a/key', { 'skill/deploy.pem': 'key' }), /deploy.pem is a file the desktop treats as secret/);
    assert.throws(attempt('a/ssh', { 'skill/keys/id_ed25519': 'key' }), /keys\/id_ed25519 is a file the desktop treats as secret/);
    assert.throws(attempt('a/creds', { 'skill/credentials.json': '{}' }), /credentials.json is a file the desktop treats as secret/);
    assert.throws(attempt('a/vault', { 'skill/secrets/token.txt': 'x' }), /secrets is a directory the desktop treats as secret/);
    assert.throws(attempt('a/config', { 'skill/secret-config.yaml': 'x: 1' }), /secret-config.yaml is a file the desktop treats as secret/);
    assert.throws(attempt('a/mac', { 'skill/__MACOSX/x': 'x' }), /__MACOSX is a directory the desktop treats as secret/);
    assert.throws(attempt('a/undescribed', { 'skill/SKILL.md': '---\nname: demo\n---\n' }), /needs YAML frontmatter with a name and a description/);
    assert.throws(attempt('a/missing', { 'skill/SKILL.md': undefined, 'skill/README.md': '# Readme\n' }), /SKILL.md is missing/);
    const bare = makeRepository(repos, 'a/bare', { 'skill/SKILL.md': SKILL_MD });
    assert.throws(() => packageSkill('demo', output, { skills: { demo: entry({ repository: 'a/bare', path: 'skill', commit: bare }) } }), /has no license file/);
    assert.equal(existsSync(output), false);
  } finally {
    if (previous === undefined) delete process.env.BANTO_COMMUNITY_GIT_BASE;
    else process.env.BANTO_COMMUNITY_GIT_BASE = previous;
    rmSync(work, { recursive: true, force: true });
  }
});
