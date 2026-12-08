#!/usr/bin/env node
// Skills of the Banto skill market: open-source agent skills kept in their
// authors' own GitHub repositories. skills.json pins each one to a reviewed
// commit; CI packages that directory exactly as committed and publishes it to
// banto-server (POST /api/skill-publish/releases) with the repository, path,
// commit, license, categories and author from skills.json. The market lists
// them; nothing installs them by default.
//
// A package is a zip whose root is the skill directory: SKILL.md at the top,
// its YAML frontmatter naming the skill and describing it. Dot files and
// directories and node_modules are left out, as the desktop leaves them out of
// a skill's hash. A skill holding a symbolic link or a file the desktop treats
// as a secret (private keys, credential files, secrets/ directories) is refused
// rather than silently trimmed. When the skill directory carries no license of
// its own, the repository's root LICENSE/COPYING and NOTICE travel with it.
// File times are set to the pinned commit's time, so a pinned commit always
// packages to the same bytes.
//
// A pinned commit must be on the default branch of the named repository:
// GitHub serves any fork's commits through the parent repository's URL.
//
// Usage:
//   skills.mjs validate                   check skills.json
//   skills.mjs verify-sources             check every pinned commit is on its repository's default branch
//   skills.mjs list                       print the skill slugs, one per line
//   skills.mjs package <slug> <out.zip>   fetch the pinned commit and package the skill
//   skills.mjs check [--markdown]         report skills whose directory changed upstream (exit 0)
//   skills.mjs pin <slug> <commit>        point a skill at another reviewed commit and bump its patch version
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALLOWED_LICENSES,
  COMMIT,
  REPOSITORY,
  VERSION,
  addLegalFiles,
  assertOnDefaultBranch,
  fail,
  fetchCommit,
  git,
  githubApi,
  safeDirectory,
  zipFiles,
} from '../banto-community/community.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SKILLS_FILE = path.join(ROOT, 'skills.json');

// The categories banto-server lists (x-banto-skill-categories).
export const CATEGORIES = new Set([
  'integrations',
  'automation',
  'research',
  'development',
  'productivity',
  'communication',
  'creative',
  'knowledge',
  'agents',
  'operations',
  'security',
  'finance',
  'lifestyle',
]);

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
// The desktop ships its own skills under these prefixes.
const RESERVED_PREFIXES = ['cindy-', 'banto-'];
const PATH_SEGMENT = /^[A-Za-z0-9._@+-]+$/;
const FIELDS = new Set(['repository', 'path', 'commit', 'version', 'license', 'categories', 'author']);
const LICENSE_FILE = /^(?:LICEN[CS]E|COPYING)(?:[.-][^/]*)?$/i;

// banto-server's limits for a skill package.
const LIMITS = { files: 2048, uncompressed: 128 * 1024 * 1024, archive: 32 * 1024 * 1024 };

// What the desktop never hashes or installs as part of a skill (isIgnoredSkillPackagePath
// and detectSensitivePath in the client) and the server refuses, beyond dot files and
// node_modules, which are simply left out.
const REFUSED_DIRECTORY = /^(?:__macosx|secrets?|credentials?|plugin-engine-accounts)$/i;
const REFUSED_BASENAMES = new Set([
  'credentials',
  'credentials.json',
  'service-account.json',
  'antigravity-oauth-token',
  'terraform.rc',
  'credentials.tfrc.json',
]);
const REFUSED_FILE = /^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|key|p12|pfx|jks|keystore|kdbx|xdt-tmp)$/i;
const SECRET_CONFIG = /^(?:secrets?|credentials?)[^/]*\.(?:json|ya?ml|toml|ini|env)$/i;

export function readSkills(file = SKILLS_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function safePath(value) {
  return safeDirectory(value) && (value === '' || value.split('/').every((segment) => PATH_SEGMENT.test(segment)));
}

function validAuthor(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 100 && !/[\u0000-\u001f\u007f]/.test(value);
}

/** Problems in skills.json. */
export function skillProblems(list) {
  if (!list || typeof list !== 'object' || !list.skills || typeof list.skills !== 'object' || Array.isArray(list.skills)) {
    return ['skills.json must have a "skills" object keyed by skill slug'];
  }
  const problems = [];
  const sources = new Set();
  for (const [slug, entry] of Object.entries(list.skills)) {
    const where = `skills.${slug}`;
    if (!SLUG.test(slug)) problems.push(`${where}: not a valid skill slug`);
    if (RESERVED_PREFIXES.some((prefix) => slug.startsWith(prefix))) problems.push(`${where}: the slug prefix is reserved for the desktop's own skills`);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${where}: must be an object`);
      continue;
    }
    for (const key of Object.keys(entry)) if (!FIELDS.has(key)) problems.push(`${where}: unknown field ${key}`);
    if (!REPOSITORY.test(entry.repository ?? '')) problems.push(`${where}.repository: must be a GitHub <owner>/<name>`);
    if (!safePath(entry.path)) problems.push(`${where}.path: must be a relative directory of plain names, or "" for the repository root`);
    if (!COMMIT.test(entry.commit ?? '')) problems.push(`${where}.commit: must be a full 40-character commit`);
    if (!VERSION.test(entry.version ?? '')) problems.push(`${where}.version: must be an x.y.z version`);
    if (!ALLOWED_LICENSES.has(entry.license)) problems.push(`${where}.license: ${entry.license} is not an allowed open-source license`);
    const categories = entry.categories;
    if (!Array.isArray(categories) || categories.length < 1 || categories.length > 3
      || new Set(categories).size !== categories.length || !categories.every((category) => CATEGORIES.has(category))) {
      problems.push(`${where}.categories: must list one to three different categories of ${[...CATEGORIES].join(', ')}`);
    }
    if (!validAuthor(entry.author)) problems.push(`${where}.author: must be a display name of 1 to 100 characters`);
    const source = `${String(entry.repository).toLowerCase()}:${entry.path}`;
    if (sources.has(source)) problems.push(`${where}: another entry packages the same directory`);
    sources.add(source);
  }
  return problems;
}

/** The `name` and `description` of SKILL.md's YAML frontmatter (plain, quoted and block scalars). */
export function frontmatter(text) {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return {};
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const field = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(lines[index]);
    if (!field) continue;
    let value = (field[2] ?? '').trim();
    if (/^[|>][-+]?$/.test(value)) {
      const block = [];
      while (index + 1 < lines.length && (lines[index + 1].trim() === '' || /^[ \t]/.test(lines[index + 1]))) {
        index += 1;
        block.push(lines[index].trim());
      }
      value = block.filter(Boolean).join(value.startsWith('|') ? '\n' : ' ');
    } else if (/^"(?:[^"\\]|\\.)*"$/.test(value)) {
      value = value.slice(1, -1).replace(/\\(.)/g, (_, character) => ({ n: '\n', t: '\t', '"': '"', '\\': '\\' })[character] ?? character);
    } else if (/^'(?:[^']|'')*'$/.test(value)) {
      value = value.slice(1, -1).replace(/''/g, "'");
    }
    fields[field[1]] = value;
  }
  return fields;
}

function entryFor(list, slug) {
  const entry = list.skills?.[slug];
  if (!entry) fail(`${slug} is not in skills.json`);
  return entry;
}

function refusal(relative, directory) {
  const name = path.posix.basename(relative);
  const lower = name.toLowerCase();
  if (directory) return REFUSED_DIRECTORY.test(name) ? 'a directory the desktop treats as secret' : null;
  if (REFUSED_BASENAMES.has(lower) || REFUSED_FILE.test(name) || SECRET_CONFIG.test(name)) return 'a file the desktop treats as secret';
  return null;
}

function packagedSkillFiles(slug, directory, prefix = '') {
  const files = [];
  for (const name of readdirSync(directory).sort()) {
    if (name.startsWith('.') || name.toLowerCase() === 'node_modules') continue;
    const absolute = path.join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) fail(`${slug}: ${relative} is a symbolic link; skills may not contain links`);
    const reason = refusal(relative, stat.isDirectory());
    if (reason) fail(`${slug}: ${relative} is ${reason}`);
    if (stat.isDirectory()) files.push(...packagedSkillFiles(slug, absolute, relative));
    else if (stat.isFile()) files.push(relative);
  }
  return files;
}

/** Fetches the pinned commit of `slug` and writes its skill package (a zip) to `output`. */
export function packageSkill(slug, output, list = readSkills()) {
  const entry = entryFor(list, slug);
  const work = mkdtempSync(path.join(tmpdir(), 'banto-skill-'));
  try {
    const repo = path.join(work, 'repo');
    const stage = path.join(work, 'skill');
    const legal = path.join(work, 'legal');
    mkdirSync(stage);
    mkdirSync(legal);
    fetchCommit(entry.repository, entry.commit, repo);
    const tree = entry.path ? `${entry.commit}:${entry.path}` : `${entry.commit}^{tree}`;
    const tar = path.join(work, 'skill.tar');
    git(['-C', repo, '-c', 'core.autocrlf=false', 'archive', '--format=tar', `--output=${tar}`, tree]);
    execFileSync('tar', ['-xf', tar, '-C', stage]);
    const files = packagedSkillFiles(slug, stage);
    if (!files.includes('SKILL.md')) fail(`${slug}: SKILL.md is missing at ${entry.repository}/${entry.path || '.'}`);
    const fields = frontmatter(readFileSync(path.join(stage, 'SKILL.md'), 'utf8'));
    if (!fields.name || !fields.description) fail(`${slug}: SKILL.md needs YAML frontmatter with a name and a description`);
    const legalFiles = addLegalFiles(slug, entry, repo, files, legal);

    const count = files.length + legalFiles.length;
    const uncompressed = files.reduce((total, file) => total + statSync(path.join(stage, file)).size, 0)
      + legalFiles.reduce((total, file) => total + statSync(path.join(legal, file)).size, 0);
    if (count > LIMITS.files) fail(`${slug}: ${count} files; the market accepts at most ${LIMITS.files}`);
    if (uncompressed > LIMITS.uncompressed) fail(`${slug}: ${uncompressed} bytes unpacked; the market accepts at most ${LIMITS.uncompressed}`);
    const time = Number(git(['-C', repo, 'show', '-s', '--format=%ct', entry.commit]).trim());
    for (const file of files) utimesSync(path.join(stage, file), time, time);
    for (const file of legalFiles) utimesSync(path.join(legal, file), time, time);
    const absolute = path.resolve(output);
    rmSync(absolute, { force: true });
    zipFiles(absolute, stage, files);
    zipFiles(absolute, legal, legalFiles);
    const size = statSync(absolute).size;
    if (size > LIMITS.archive) fail(`${slug}: the package is ${size} bytes; the market accepts at most ${LIMITS.archive}`);
    console.log(`${slug} ${entry.version}: ${count} files, ${size} bytes from ${entry.repository}@${entry.commit.slice(0, 12)}`);
    return { files: count, bytes: size };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Checks every pinned commit once, however many skills share it. */
export function verifySources(list = readSkills()) {
  const checked = new Set();
  for (const [slug, entry] of Object.entries(list.skills)) {
    const source = `${entry.repository}@${entry.commit}`;
    if (!checked.has(source)) {
      assertOnDefaultBranch(entry.repository, entry.commit);
      checked.add(source);
    }
    console.log(`${slug}: ${entry.repository}@${entry.commit.slice(0, 12)} is on its default branch`);
  }
}

function contentsPath(file) {
  return file.split('/').map(encodeURIComponent).join('/');
}

/** Skills whose directory differs on the default branch from the pinned commit, or whose license changed. */
export function checkUpdates(list = readSkills()) {
  const cache = new Map();
  const cached = (route) => {
    if (!cache.has(route)) cache.set(route, githubApi(route));
    return cache.get(route);
  };
  const treeOf = (repository, ref, directory) => {
    if (!directory) return cached(`repos/${repository}/commits/${ref}`).commit.tree.sha;
    const parent = path.posix.dirname(directory);
    const listing = cached(`repos/${repository}/contents/${parent === '.' ? '' : contentsPath(parent)}?ref=${ref}`);
    return listing.find((item) => item.name === path.posix.basename(directory) && item.type === 'dir')?.sha ?? null;
  };
  const updates = [];
  for (const [slug, entry] of Object.entries(list.skills)) {
    try {
      const repository = cached(`repos/${entry.repository}`);
      const head = cached(`repos/${entry.repository}/commits/${repository.default_branch}`).sha;
      if (head === entry.commit) continue;
      const pinned = treeOf(entry.repository, entry.commit, entry.path);
      const current = treeOf(entry.repository, head, entry.path);
      if (current === null) {
        updates.push({ slug, problem: `${entry.path || 'the repository root'} is gone from ${repository.default_branch}` });
        continue;
      }
      const notes = [];
      const listing = cached(`repos/${entry.repository}/contents/${contentsPath(entry.path)}?ref=${head}`);
      if (!listing.some((item) => item.type === 'file' && LICENSE_FILE.test(item.name))) {
        const license = repository.license?.spdx_id ?? null;
        if (license !== entry.license) notes.push(`repository license is now ${license ?? 'missing'}`);
      }
      if (current !== pinned) {
        updates.push({
          slug, from: entry.version, commit: head,
          compare: `https://github.com/${entry.repository}/compare/${entry.commit}...${head}`,
          ...(notes.length ? { problem: notes.join('; ') } : {}),
        });
      } else if (notes.length) {
        updates.push({ slug, problem: notes.join('; ') });
      }
    } catch (error) {
      updates.push({ slug, problem: `could not read ${entry.repository}: ${String(error.stderr || error.message).trim().split('\n')[0]}` });
    }
  }
  return updates;
}

function markdown(updates) {
  if (updates.length === 0) return 'Every skill is at its newest upstream content.';
  const lines = [
    'Skills whose directory changed upstream. Review each change, then pin it:',
    '`node .github/banto-skills/skills.mjs pin <slug> <commit>` and commit skills.json.',
    '',
    '| Skill | Pinned | Upstream | Changes | Note |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const update of updates) {
    lines.push(`| ${update.slug} | ${update.from ?? ''} | ${update.commit ? update.commit.slice(0, 12) : ''} | ${update.compare ? `[diff](${update.compare})` : ''} | ${update.problem ?? ''} |`);
  }
  return lines.join('\n');
}

function nextPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

/** Points `slug` at `commit` and bumps its patch version. */
export function pin(slug, commit, file = SKILLS_FILE) {
  const list = readSkills(file);
  const entry = entryFor(list, slug);
  if (!COMMIT.test(commit)) fail('pin needs a full 40-character commit');
  if (commit === entry.commit) fail(`${slug} is already pinned at ${commit}`);
  assertOnDefaultBranch(entry.repository, commit);
  const skillFile = entry.path ? `${entry.path}/SKILL.md` : 'SKILL.md';
  const content = githubApi(`repos/${entry.repository}/contents/${contentsPath(skillFile)}?ref=${commit}`).content;
  const fields = frontmatter(Buffer.from(content, 'base64').toString('utf8'));
  if (!fields.name || !fields.description) fail(`${slug}: SKILL.md at ${commit} needs a name and a description`);
  const version = nextPatch(entry.version);
  list.skills[slug] = { ...entry, commit, version };
  writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`${slug}: ${entry.version} -> ${version} at ${commit}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'validate') {
      const list = readSkills();
      const problems = skillProblems(list);
      for (const problem of problems) console.error(problem);
      if (problems.length > 0) process.exit(1);
      console.log(`skills.json: ${Object.keys(list.skills).length} skills`);
    } else if (command === 'verify-sources') {
      verifySources();
    } else if (command === 'list') {
      for (const slug of Object.keys(readSkills().skills).sort()) console.log(slug);
    } else if (command === 'package' && args.length === 2) {
      packageSkill(args[0], args[1]);
    } else if (command === 'check') {
      const updates = checkUpdates();
      console.log(args.includes('--markdown') ? markdown(updates) : JSON.stringify(updates, null, 2));
    } else if (command === 'pin' && args.length === 2) {
      pin(args[0], args[1]);
    } else {
      console.error('usage: skills.mjs validate | verify-sources | list | package <slug> <out.zip> | check [--markdown] | pin <slug> <commit>');
      process.exit(1);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
