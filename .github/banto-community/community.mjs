#!/usr/bin/env node
// Community plugins of the Banto plugin market: open-source Cindy plugins kept
// in their authors' own GitHub repositories. community-plugins.json pins each
// one to a reviewed commit; CI packages that commit exactly as the author
// committed it (no branding, no version change) and publishes it with
// x-banto-publisher: community, so the desktop lists it as a community plugin
// and never installs it by default. The author's LICENSE and README travel in
// the package.
//
// Packaging follows the desktop's own plugin packer (forge.ts): the plugin
// directory without dot files, node_modules or .cindy files, and the same size
// limits. Symbolic links are left out. When the plugin directory carries no
// license of its own, the repository's root LICENSE/COPYING and NOTICE travel
// with it, as MIT, BSD, Apache-2.0 and the GPL family require. Nothing is ever
// written into the extracted plugin files, which the author controls.
//
// A pinned commit must be on the default branch of the named repository:
// GitHub serves any fork's commits through the parent repository's URL.
//
// Usage:
//   community.mjs validate                  check community-plugins.json
//   community.mjs verify-sources            check every pinned commit is on its repository's default branch
//   community.mjs list                      print the pinned plugin ids, one per line
//   community.mjs package <id> <out.cindy>  fetch the pinned commit and package it
//   community.mjs check [--markdown]        report newer upstream versions (exit 0)
//   community.mjs pin <id> <commit>         point an entry at another reviewed commit
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LIST_FILE = path.join(ROOT, 'community-plugins.json');

// Licenses that allow redistributing the plugin as published, with its source.
export const ALLOWED_LICENSES = new Set([
  '0BSD',
  'AGPL-3.0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'GPL-2.0',
  'GPL-3.0',
  'ISC',
  'LGPL-2.1',
  'LGPL-3.0',
  'MIT',
  'MPL-2.0',
  'Unlicense',
]);

const GHOST_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
// The desktop trusts market plugins with these id prefixes as official
// (GHOST_OFFICIAL_ID_PREFIXES in the client); the server refuses them too.
const OFFICIAL_ID_PREFIXES = ['cindy-', 'filo-', 'xd-'];
export const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
export const COMMIT = /^[0-9a-f]{40}$/;
export const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const LICENSE_FILE = /^(?:LICEN[CS]E|COPYING)(?:[.-][^/]*)?$/i;
const NOTICE_FILE = /^NOTICE(?:\.[^/]*)?$/i;

// The desktop's plugin packer limits (apps/desktop/src/main/cindy-brain/forge.ts).
const LIMITS = {
  basic: { files: 256, uncompressed: 32 * 1024 * 1024, archive: 8 * 1024 * 1024 },
  node: { files: 2048, uncompressed: 256 * 1024 * 1024, archive: 128 * 1024 * 1024 },
};

export function fail(message) {
  throw new Error(message);
}

export function readList(file = LIST_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function safeDirectory(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.startsWith('/') || value.endsWith('/') || value.includes('\\')) return false;
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

/** Problems in community-plugins.json; `officialIds` are the ids the repository's own plugins use. */
export function listProblems(list, officialIds = new Set()) {
  const problems = [];
  if (!list || typeof list !== 'object' || !list.plugins || typeof list.plugins !== 'object' || Array.isArray(list.plugins)) {
    return ['community-plugins.json must have a "plugins" object keyed by plugin id'];
  }
  const sources = new Set();
  for (const [id, entry] of Object.entries(list.plugins)) {
    const where = `plugins.${id}`;
    if (!GHOST_ID.test(id)) problems.push(`${where}: not a valid plugin id`);
    if (officialIds.has(id)) problems.push(`${where}: an official plugin already uses this id`);
    if (OFFICIAL_ID_PREFIXES.some((prefix) => id.startsWith(prefix))) problems.push(`${where}: the id prefix is reserved for official plugins`);
    if (!entry || typeof entry !== 'object') {
      problems.push(`${where}: must be an object`);
      continue;
    }
    const known = new Set(['repository', 'path', 'commit', 'version', 'license']);
    for (const key of Object.keys(entry)) if (!known.has(key)) problems.push(`${where}: unknown field ${key}`);
    if (!REPOSITORY.test(entry.repository ?? '')) problems.push(`${where}.repository: must be a GitHub <owner>/<name>`);
    if (!safeDirectory(entry.path)) problems.push(`${where}.path: must be a relative directory, or "" for the repository root`);
    if (!COMMIT.test(entry.commit ?? '')) problems.push(`${where}.commit: must be a full 40-character commit`);
    if (!VERSION.test(entry.version ?? '')) problems.push(`${where}.version: must be the x.y.z version in ghost.json at that commit`);
    if (!ALLOWED_LICENSES.has(entry.license)) problems.push(`${where}.license: ${entry.license} is not an allowed open-source license`);
    const source = `${String(entry.repository).toLowerCase()}:${entry.path}`;
    if (sources.has(source)) problems.push(`${where}: another entry packages the same directory`);
    sources.add(source);
  }
  return problems;
}

export function officialPluginIds(root = ROOT) {
  const ids = new Set();
  for (const name of readdirSync(root)) {
    const manifest = path.join(root, name, 'ghost.json');
    if (!name.startsWith('.') && existsSync(manifest)) ids.add(JSON.parse(readFileSync(manifest, 'utf8')).id);
  }
  return ids;
}

function entryFor(list, id) {
  const entry = list.plugins?.[id];
  if (!entry) fail(`${id} is not in community-plugins.json`);
  return entry;
}

function repositoryUrl(repository) {
  const base = process.env.BANTO_COMMUNITY_GIT_BASE ?? 'https://github.com/';
  return `${base}${repository}.git`;
}

export function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

export function fetchCommit(repository, commit, directory) {
  git(['init', '-q', directory]);
  git(['-C', directory, 'fetch', '-q', '--depth', '1', '--no-tags', repositoryUrl(repository), commit]);
}

function skipped(name) {
  const lower = name.toLowerCase();
  return name.startsWith('.') || lower === 'node_modules' || lower.endsWith('.cindy');
}

function packagedFiles(directory, prefix = '') {
  const files = [];
  for (const name of readdirSync(directory).sort()) {
    if (skipped(name)) continue;
    const absolute = path.join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) files.push(...packagedFiles(absolute, relative));
    else if (stat.isFile()) files.push(relative);
  }
  return files;
}

function checkManifest(id, entry, stage, files) {
  if (!files.includes('ghost.json')) fail(`${id}: ghost.json is missing at ${entry.repository}/${entry.path || '.'}`);
  const manifest = JSON.parse(readFileSync(path.join(stage, 'ghost.json'), 'utf8'));
  if (manifest.id !== id) fail(`${id}: ghost.json id is ${manifest.id}`);
  if (manifest.version !== entry.version) fail(`${id}: ghost.json version is ${manifest.version}, community-plugins.json says ${entry.version}`);
  if (Object.prototype.hasOwnProperty.call(manifest, 'namespace')) fail(`${id}: ghost.json must not declare a namespace`);
  for (const field of ['entry', 'icon', 'settingsHtml']) {
    if (typeof manifest[field] === 'string' && !files.includes(manifest[field])) fail(`${id}: ghost.json ${field} ${manifest[field]} is not in the package`);
  }
  return manifest;
}

/** Writes the repository's root license and notice into `legal` when the package has none; returns their names. */
export function addLegalFiles(id, entry, repo, files, legal) {
  const own = (pattern) => files.some((file) => !file.includes('/') && pattern.test(file));
  if (own(LICENSE_FILE)) return [];
  const rootFiles = git(['-C', repo, 'ls-tree', '--name-only', entry.commit]).split('\n').filter(Boolean);
  const names = rootFiles.filter((name) => (LICENSE_FILE.test(name) || (NOTICE_FILE.test(name) && !own(NOTICE_FILE)))
    && !files.some((file) => file === name || file.startsWith(`${name}/`)));
  if (!names.some((name) => LICENSE_FILE.test(name))) fail(`${id}: ${entry.repository} has no license file to ship with the package`);
  for (const name of names) {
    writeFileSync(path.join(legal, name), execFileSync('git', ['-C', repo, 'show', `${entry.commit}:${name}`], { maxBuffer: 16 * 1024 * 1024 }), { flag: 'wx' });
  }
  return names;
}

export function zipFiles(archive, directory, files) {
  for (let index = 0; index < files.length; index += 200) {
    execFileSync('zip', ['-q', '-X', '-D', archive, '--', ...files.slice(index, index + 200)], { cwd: directory, env: { ...process.env, TZ: 'UTC' } });
  }
}

/** Fetches the pinned commit of `id` and writes its `.cindy` package to `output`. */
export function packageCommunityPlugin(id, output, list = readList()) {
  const entry = entryFor(list, id);
  const work = mkdtempSync(path.join(tmpdir(), 'banto-community-'));
  try {
    const repo = path.join(work, 'repo');
    const stage = path.join(work, 'plugin');
    const legal = path.join(work, 'legal');
    mkdirSync(stage);
    mkdirSync(legal);
    fetchCommit(entry.repository, entry.commit, repo);
    const tree = entry.path ? `${entry.commit}:${entry.path}` : `${entry.commit}^{tree}`;
    const tar = path.join(work, 'plugin.tar');
    git(['-C', repo, '-c', 'core.autocrlf=false', 'archive', '--format=tar', `--output=${tar}`, tree]);
    execFileSync('tar', ['-xf', tar, '-C', stage]);
    const files = packagedFiles(stage);
    const manifest = checkManifest(id, entry, stage, files);
    const legalFiles = addLegalFiles(id, entry, repo, files, legal);

    const limits = manifest.node != null ? LIMITS.node : LIMITS.basic;
    const count = files.length + legalFiles.length;
    const uncompressed = files.reduce((total, file) => total + statSync(path.join(stage, file)).size, 0)
      + legalFiles.reduce((total, file) => total + statSync(path.join(legal, file)).size, 0);
    if (count > limits.files) fail(`${id}: ${count} files; the desktop accepts at most ${limits.files}`);
    if (uncompressed > limits.uncompressed) fail(`${id}: ${uncompressed} bytes unpacked; the desktop accepts at most ${limits.uncompressed}`);
    const absolute = path.resolve(output);
    rmSync(absolute, { force: true });
    zipFiles(absolute, stage, files);
    zipFiles(absolute, legal, legalFiles);
    const size = statSync(absolute).size;
    if (size > limits.archive) fail(`${id}: the package is ${size} bytes; the desktop accepts at most ${limits.archive}`);
    console.log(`${id} ${entry.version}: ${count} files from ${entry.repository}@${entry.commit.slice(0, 12)}`);
    return { files: count, bytes: size };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

export function githubApi(route) {
  return JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}

/** Fails unless `commit` is on the default branch of `repository` (and not only in some fork of it). */
export function assertOnDefaultBranch(repository, commit) {
  const branch = githubApi(`repos/${repository}`).default_branch;
  const status = execFileSync('gh', ['api', `repos/${repository}/compare/${commit}...${encodeURIComponent(branch)}`, '--jq', '.status'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (status !== 'ahead' && status !== 'identical') {
    fail(`${repository}@${commit.slice(0, 12)} is not on its default branch ${branch} (${status})`);
  }
}

/** Newer upstream versions of the pinned plugins: on the default branch, a higher ghost.json version. */
export function checkUpdates(list = readList()) {
  const updates = [];
  for (const [id, entry] of Object.entries(list.plugins)) {
    try {
      const repository = githubApi(`repos/${entry.repository}`);
      const head = githubApi(`repos/${entry.repository}/commits/${repository.default_branch}`).sha;
      const manifestPath = entry.path ? `${entry.path}/ghost.json` : 'ghost.json';
      const file = githubApi(`repos/${entry.repository}/contents/${manifestPath}?ref=${head}`);
      const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
      const license = repository.license?.spdx_id ?? null;
      const licenseChanged = license !== entry.license && license !== 'NOASSERTION';
      if (manifest.id !== id) {
        updates.push({ id, problem: `ghost.json at ${head.slice(0, 12)} now says id ${manifest.id}` });
      } else if (VERSION.test(manifest.version ?? '') && compareVersions(manifest.version, entry.version) > 0) {
        updates.push({
          id, from: entry.version, to: manifest.version, commit: head,
          compare: `https://github.com/${entry.repository}/compare/${entry.commit}...${head}`,
          ...(licenseChanged ? { problem: `license is now ${license}` } : {}),
        });
      } else if (licenseChanged) {
        updates.push({ id, problem: `license is now ${license}` });
      }
    } catch (error) {
      updates.push({ id, problem: `could not read ${entry.repository}: ${String(error.stderr || error.message).trim().split('\n')[0]}` });
    }
  }
  return updates;
}

function markdown(updates) {
  if (updates.length === 0) return 'Every community plugin is at its newest upstream version.';
  const lines = [
    'Newer upstream versions of community plugins. Review each change, then pin it:',
    '`node .github/banto-community/community.mjs pin <id> <commit>` and commit community-plugins.json.',
    '',
    '| Plugin | Pinned | Upstream | Changes | Note |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const update of updates) {
    lines.push(`| ${update.id} | ${update.from ?? ''} | ${update.to ?? ''} | ${update.compare ? `[diff](${update.compare})` : ''} | ${update.problem ?? ''} |`);
  }
  return lines.join('\n');
}

/** Points `id` at `commit`, taking the version from ghost.json there. */
export function pin(id, commit, file = LIST_FILE) {
  const list = readList(file);
  const entry = entryFor(list, id);
  if (!COMMIT.test(commit)) fail('pin needs a full 40-character commit');
  assertOnDefaultBranch(entry.repository, commit);
  const manifestPath = entry.path ? `${entry.path}/ghost.json` : 'ghost.json';
  const content = githubApi(`repos/${entry.repository}/contents/${manifestPath}?ref=${commit}`).content;
  const manifest = JSON.parse(Buffer.from(content, 'base64').toString('utf8'));
  if (manifest.id !== id) fail(`${id}: ghost.json at ${commit} says id ${manifest.id}`);
  list.plugins[id] = { ...entry, commit, version: manifest.version };
  writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`${id}: ${entry.version} -> ${manifest.version} at ${commit}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'validate') {
      const problems = listProblems(readList(), officialPluginIds());
      for (const problem of problems) console.error(problem);
      if (problems.length > 0) process.exit(1);
      console.log(`community-plugins.json: ${Object.keys(readList().plugins).length} plugins`);
    } else if (command === 'verify-sources') {
      for (const [id, entry] of Object.entries(readList().plugins)) {
        assertOnDefaultBranch(entry.repository, entry.commit);
        console.log(`${id}: ${entry.repository}@${entry.commit.slice(0, 12)} is on its default branch`);
      }
    } else if (command === 'list') {
      for (const id of Object.keys(readList().plugins).sort()) console.log(id);
    } else if (command === 'package' && args.length === 2) {
      packageCommunityPlugin(args[0], args[1]);
    } else if (command === 'check') {
      const updates = checkUpdates();
      console.log(args.includes('--markdown') ? markdown(updates) : JSON.stringify(updates, null, 2));
    } else if (command === 'pin' && args.length === 2) {
      pin(args[0], args[1]);
    } else {
      console.error('usage: community.mjs validate | verify-sources | list | package <id> <out.cindy> | check [--markdown] | pin <id> <commit>');
      process.exit(1);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
