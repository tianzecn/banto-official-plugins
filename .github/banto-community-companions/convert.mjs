#!/usr/bin/env node
// Community companions of the Banto companion market, converted from the roles
// of tianzecn/agency-agents-zh (a fork of the Chinese edition of
// msitarzewski/agency-agents, MIT). The fork's .github/banto/ data says which
// role directories are listed and in which Banto categories, which roles are
// left out, their English listings and the community teams; this script only
// reads that data, it never runs code of the fork.
//
// community-companions.json pins the fork commit last published and, per entry,
// its version, the digest of its converted content (without the version, the
// change note and the source commit), the change note and the fork commit the
// content last changed at. A sync converts the fork's main, publishes the
// entries whose digest changed with the patch version raised, publishes new
// entries at 1.0.0, takes the entries that left the fork off the market and
// writes the new lock. An unchanged entry keeps its version, change note and
// source commit, so it packages to the same bytes as before.
//
// Usage:
//   convert.mjs plan <out> [--all] [--url <git url>]
//     <out>/plan.json     { commit, publish: [{ kind, slug, version }], delist: [slug], skipped, warnings }
//     <out>/lock.json     the new community-companions.json
//     <out>/companions/<slug>.zip and <out>/teams/<slug>.zip, the packages to publish
//   --all publishes every listed entry, for seeding a new server.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as OpenCC from 'opencc-js';
import { fail, git } from '../banto-community/community.mjs';
import { COMPANIONS, TEAMS, allProblems, companionSlugs, packageCompanion, packageTeam, teamSlugs } from '../banto-companions/companions.mjs';
import { frontmatter } from '../banto-skills/skills.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LOCK_FILE = path.join(ROOT, 'community-companions.json');
export const SLUG_PREFIX = 'agency-';
const DATA = '.github/banto';
const LIMITS = { identity: 12000, name: 64, description: 2000, summary: 200, subject: 300 };
const EMOJI = /^\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*$/u;
const AVATARS = { business: '💼', content: '✍️', development: '💻', finance: '💰', operations: '⚙️', lifestyle: '🌱' };
const NO_SKILLS = { skills: {} };
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TEAM_FILE = /^[^/\\\0-\x1f]{1,100}\.(md|txt)$/;
const PROBLEM_ENTRY = /^(companions|companion-teams)\/([a-z0-9][a-z0-9-]*)/;

const toTaiwan = OpenCC.Converter({ from: 'cn', to: 'twp' });

export function readLock(file = LOCK_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The longest start of `text` within `limit` UTF-16 units that does not split a character. */
function clip(text, limit) {
  let out = '';
  for (const character of text) {
    if (out.length + character.length > limit) break;
    out += character;
  }
  return out;
}

/** At most `limit` characters, cut after the last full sentence that fits, or with an ellipsis. */
export function summaryOf(text, limit = LIMITS.summary) {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  const cut = clip(flat, limit);
  const end = Math.max(...[...'。！？；!?'].map((mark) => cut.lastIndexOf(mark)));
  if (end >= limit / 3) return cut.slice(0, end + 1);
  return `${clip(flat, limit - 1).trimEnd()}…`;
}

const SPLIT_POINTS = [(line) => /^## /.test(line), (line) => /^### /.test(line), (line) => line.trim() === ''];

/**
 * The body as IDENTITY.md alone, or split into IDENTITY.md and RULES.md at a level-two heading, else a level-three
 * heading, else a blank line, never inside a code block; null when no split leaves both parts within `limit`.
 */
export function splitBody(body, limit = LIMITS.identity) {
  if (body.length <= limit) return [body];
  for (const isPoint of SPLIT_POINTS) {
    const starts = [];
    let fenced = false;
    let offset = 0;
    for (const line of body.split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      else if (!fenced && offset > 0 && isPoint(line)) starts.push(offset);
      offset += line.length + 1;
    }
    const point = starts.filter((start) => body.slice(0, start).trimEnd().length + 1 <= limit && body.length - start <= limit).pop();
    if (point !== undefined) return [`${body.slice(0, point).trimEnd()}\n`, body.slice(point).replace(/^\n+/, '')];
  }
  return null;
}

function bodyOf(text) {
  const match = /^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const body = (match ? text.slice(match[0].length) : text).replace(/\r\n/g, '\n').replace(/^\n+/, '');
  return body.endsWith('\n') ? body : `${body}\n`;
}

function listing(name, summary, english) {
  return {
    'zh-CN': { name, summary: summaryOf(summary) },
    'zh-TW': { name: toTaiwan(name), summary: summaryOf(toTaiwan(summary)) },
    en: english ?? { name, summary: summaryOf(summary) },
  };
}

function markdownFiles(fork, directory) {
  const files = [];
  for (const name of readdirSync(path.join(fork, directory)).sort()) {
    if (name.startsWith('.')) continue;
    const relative = `${directory}/${name}`;
    const stat = lstatSync(path.join(fork, relative));
    if (stat.isDirectory()) files.push(...markdownFiles(fork, relative));
    else if (stat.isFile() && name.endsWith('.md')) files.push(relative);
  }
  return files;
}

export const roleSlug = (file) => `${SLUG_PREFIX}${path.posix.basename(file, '.md')}`;
export const teamSlug = (directory) => `${SLUG_PREFIX}${directory}`;

/** A role file converted to a companion directory (`files` by name), or `{ skip }` with the reason. */
export function convertRole(file, text, { categories, english, credit }) {
  const fields = frontmatter(text);
  const name = fields.name?.trim() ?? '';
  const description = fields.description?.trim() ?? '';
  if (!name || name.length > LIMITS.name) return { skip: `名称为空或超过 ${LIMITS.name} 字` };
  if (!description || description.length > LIMITS.description) return { skip: `简介为空或超过 ${LIMITS.description} 字` };
  if (!SLUG.test(roleSlug(file))) return { skip: '文件名只能用小写字母、数字和连字符' };
  const body = bodyOf(text);
  if (!body.trim()) return { skip: '正文为空' };
  const parts = splitBody(body);
  if (!parts) return { skip: `正文 ${body.length} 字，按标题或空行拆成两段后仍超过 ${LIMITS.identity} 字` };
  const files = { 'IDENTITY.md': parts[0] };
  if (parts[1]) files['RULES.md'] = parts[1];
  const avatar = EMOJI.test(fields.emoji ?? '') ? fields.emoji : AVATARS[categories[0]];
  return {
    manifest: {
      schemaVersion: 1,
      kind: 'companion',
      slug: roleSlug(file),
      categories,
      listing: listing(name, description, english),
      plugins: [],
      openSkills: [],
      source: { ...credit, path: file },
      template: { name, description, avatar, skills: [] },
    },
    files,
  };
}

/** A community team converted to a team directory, or `{ skip }`; `members` maps role files to companion slugs. */
export function convertTeam(directory, team, notes, { members, credit }) {
  const missing = team.members.filter((file) => !members.has(file));
  if (missing.length > 0) return { skip: `成员没有上架：${missing.join('、')}` };
  return {
    manifest: {
      schemaVersion: 1,
      kind: 'team',
      slug: teamSlug(directory),
      categories: team.categories,
      listing: listing(team.name, team.summary, team.en),
      members: team.members.map((file) => members.get(file)),
      group: { name: team.group },
      files: team.files ?? [],
      source: { ...credit, path: `${DATA}/teams/${directory}` },
    },
    files: Object.fromEntries((team.files ?? []).map((name) => [`files/${name}`, notes[name]])),
  };
}

/** The digest of an entry's content: its manifest without version, change note and source commit, and its files. */
export function digestOf(entry) {
  const { version, changeNote, source, ...manifest } = entry.manifest;
  const { commit, ...origin } = source;
  const files = Object.keys(entry.files).sort().map((name) => [name, createHash('sha256').update(entry.files[name]).digest('hex')]);
  return createHash('sha256').update(JSON.stringify({ manifest: { ...manifest, source: origin }, files })).digest('hex');
}

function nextPatch(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function readTeam(teamsDirectory, directory) {
  const where = path.join(teamsDirectory, directory);
  let team;
  try {
    team = JSON.parse(readFileSync(path.join(where, 'team.json'), 'utf8'));
  } catch {
    return { skip: 'team.json 读不出来' };
  }
  if (!team || !Array.isArray(team.members) || !team.members.every((file) => typeof file === 'string')
    || !Array.isArray(team.files ?? []) || !(team.files ?? []).every((name) => typeof name === 'string' && TEAM_FILE.test(name))) {
    return { skip: 'team.json 的成员或分工说明文件名不对' };
  }
  const notes = {};
  for (const name of team.files ?? []) {
    const file = path.join(where, 'files', name);
    if (!existsSync(file) || !lstatSync(file).isFile()) return { skip: `分工说明 ${name} 不是普通文件` };
    notes[name] = readFileSync(file, 'utf8');
  }
  return { team, notes };
}

/**
 * Keeps one entry per market slug: the one the lock already gives it (same kind and path), else the first. While the
 * lock's path is still in the fork no other path takes its slug, even when that role is skipped for now, and an entry
 * of another kind than the lock's never does, as the market keeps a slug a companion or a team for good.
 */
function claim(entries, lock, inFork) {
  const bySlug = new Map();
  for (const entry of entries) {
    const list = bySlug.get(entry.manifest.slug) ?? [];
    list.push(entry);
    bySlug.set(entry.manifest.slug, list);
  }
  const kept = new Set();
  const lost = [];
  for (const [slug, list] of bySlug) {
    const held = lock.items?.[slug];
    const eligible = !held ? list
      : inFork(held.path) ? list.filter((entry) => entry.manifest.kind === held.kind && entry.manifest.source.path === held.path)
        : list.filter((entry) => entry.manifest.kind === held.kind);
    const owner = eligible.find((entry) => entry.manifest.source.path === held?.path) ?? eligible[0];
    if (owner) kept.add(owner);
    for (const entry of list) {
      if (entry !== owner) lost.push({ path: entry.manifest.source.path, reason: `市场代号 ${slug} 已归 ${owner?.manifest.source.path ?? held.path}` });
    }
  }
  return { kept, lost };
}

/** Every role and team of the fork checkout at `fork`, converted; `skipped` and `warnings` say what was left out. */
export function convertFork(fork, lock) {
  const { repository, license, author } = lock;
  const catalog = JSON.parse(readFileSync(path.join(fork, DATA, 'catalog.json'), 'utf8'));
  const english = JSON.parse(readFileSync(path.join(fork, DATA, 'listings.json'), 'utf8'));
  const excluded = new Set(Object.keys(catalog.exclude ?? {}));
  const credit = { repository, license, author };
  const roles = [];
  const skipped = [];
  const warnings = [];
  for (const [directory, categories] of Object.entries(catalog.directories)) {
    if (!existsSync(path.join(fork, directory))) continue;
    if (!lstatSync(path.join(fork, directory)).isDirectory()) {
      skipped.push({ path: directory, reason: '不是普通目录' });
      continue;
    }
    for (const file of markdownFiles(fork, directory)) {
      const text = readFileSync(path.join(fork, file), 'utf8');
      const fields = frontmatter(text);
      if (!fields.name || !fields.description || excluded.has(file)) continue;
      const entry = convertRole(file, text, { categories: catalog.files?.[file]?.categories ?? categories, english: english[file], credit });
      if (entry.skip) {
        skipped.push({ path: file, reason: entry.skip });
        continue;
      }
      if (!english[file]) warnings.push(`${file}: no English listing in ${DATA}/listings.json; the Chinese one stands in`);
      roles.push(entry);
    }
  }
  const teamsDirectory = path.join(fork, DATA, 'teams');
  const teamDirectories = existsSync(teamsDirectory)
    ? readdirSync(teamsDirectory).filter((name) => !name.startsWith('.') && lstatSync(path.join(teamsDirectory, name)).isDirectory()).sort()
    : [];
  const placeholders = teamDirectories.filter((directory) => SLUG.test(teamSlug(directory)))
    .map((directory) => ({ manifest: { kind: 'team', slug: teamSlug(directory), source: { path: `${DATA}/teams/${directory}` } }, directory }));
  for (const directory of teamDirectories.filter((name) => !SLUG.test(teamSlug(name)))) {
    skipped.push({ path: `${DATA}/teams/${directory}`, reason: '目录名只能用小写字母、数字和连字符' });
  }
  const { kept, lost } = claim([...roles, ...placeholders], lock, (where) => existsSync(path.join(fork, where)));
  skipped.push(...lost);
  const companions = roles.filter((entry) => kept.has(entry));
  const members = new Map(companions.map((entry) => [entry.manifest.source.path, entry.manifest.slug]));
  const teams = [];
  for (const { directory } of placeholders.filter((entry) => kept.has(entry))) {
    const read = readTeam(teamsDirectory, directory);
    const entry = read.skip ? read : convertTeam(directory, read.team, read.notes, { members, credit });
    if (entry.skip) skipped.push({ path: `${DATA}/teams/${directory}`, reason: entry.skip });
    else teams.push(entry);
  }
  return { companions, teams, skipped, warnings };
}

/**
 * Versions the converted entries against `lock`. `origin(path)` is the last fork commit that changed `path`, as
 * `{ commit, subject }`; it is the entry's source commit, so a retried or repeated sync packages the same bytes.
 * Returns the new lock, the same lock with what is being sent marked `pending` (recorded before sending, so a
 * version some server may hold is never reused for other content), and what to publish and take off the market.
 */
export function versionEntries({ companions, teams }, lock, head, { origin, all = false, reserved = new Set() }) {
  const items = {};
  const publish = [];
  const conflicts = [];
  for (const entry of [...companions, ...teams]) {
    const { slug, kind } = entry.manifest;
    if (reserved.has(slug)) {
      conflicts.push(slug);
      continue;
    }
    const digest = digestOf(entry);
    const previous = lock.items[slug];
    const where = entry.manifest.source.path;
    let item;
    if (!previous) {
      item = { kind, path: where, version: '1.0.0', digest, changeNote: `首次上架，来自 ${lock.repository}。`, commit: origin(where).commit };
    } else if (previous.delisted || previous.digest !== digest || previous.kind !== kind) {
      const last = origin(where);
      const title = last.commit !== previous.commit ? last.subject.trim().slice(0, LIMITS.subject) : '';
      const changeNote = title ? `同步 ${lock.repository} 的更新：${title}` : `同步 ${lock.repository} 的更新。`;
      item = { kind, path: where, version: nextPatch(previous.version), digest, changeNote, commit: last.commit };
    } else {
      item = { kind, path: previous.path, version: previous.version, digest, changeNote: previous.changeNote, commit: previous.commit };
    }
    items[slug] = item;
    entry.manifest = { ...entry.manifest, version: item.version, changeNote: item.changeNote, source: { ...entry.manifest.source, commit: item.commit } };
    if (all || item.version !== previous?.version || previous?.delisted || previous?.pending) publish.push({ kind, slug, version: item.version });
  }
  const delist = [];
  for (const [slug, previous] of Object.entries(lock.items)) {
    if (items[slug]) continue;
    const { pending, ...kept } = previous;
    if (!previous.delisted || pending) delist.push(slug);
    items[slug] = { ...kept, delisted: true };
  }
  const sending = new Set([...publish.map(({ slug }) => slug), ...delist]);
  const slugs = Object.keys(items).sort();
  return {
    lock: { ...lock, commit: head, items: Object.fromEntries(slugs.map((slug) => [slug, items[slug]])) },
    reserved: { ...lock, commit: head, items: Object.fromEntries(slugs.map((slug) => [slug, sending.has(slug) ? { ...items[slug], pending: true } : items[slug]])) },
    publish,
    delist,
    conflicts,
  };
}

/** Writes the converted entries as companions/<slug>/ and companion-teams/<slug>/ under `root`. */
export function writeEntries(root, { companions, teams }) {
  for (const [parent, entries, manifestName] of [[COMPANIONS, companions, 'companion.json'], [TEAMS, teams, 'team.json']]) {
    for (const entry of entries) {
      const directory = path.join(root, parent, entry.manifest.slug);
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, manifestName), `${JSON.stringify(entry.manifest, null, 2)}\n`);
      for (const [name, content] of Object.entries(entry.files)) {
        mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
        writeFileSync(path.join(directory, name), content);
      }
    }
  }
}

function checkout(url, directory) {
  git(['clone', '--quiet', '--single-branch', '--branch', 'main', url, directory]);
  return git(['-C', directory, 'rev-parse', 'HEAD']).trim();
}

function originIn(fork) {
  return (where) => {
    const [commit, subject = ''] = git(['-C', fork, 'log', '-1', '--format=%H%x09%s', 'HEAD', '--', where]).trim().split('\t');
    if (!/^[0-9a-f]{40}$/.test(commit)) fail(`${where}: no fork commit changed it`);
    return { commit, subject };
  };
}

/** Converts the fork at `url`, versions it against the lock and packages what to publish into `out`. */
export function plan(out, { url, lock = readLock(), all = false, root = ROOT } = {}) {
  const work = mkdtempSync(path.join(tmpdir(), 'banto-community-companions-'));
  try {
    const fork = path.join(work, 'fork');
    const head = checkout(url ?? `https://github.com/${lock.repository}.git`, fork);
    const converted = convertFork(fork, lock);
    const reserved = new Set([...companionSlugs(root), ...teamSlugs(root)]);
    const stage = path.join(work, 'stage');
    let result;
    for (;;) {
      result = versionEntries(converted, lock, head, { origin: originIn(fork), all, reserved });
      if (result.conflicts.length > 0) fail(`community entries use the slugs of official ones: ${result.conflicts.join(', ')}`);
      rmSync(stage, { recursive: true, force: true });
      writeEntries(stage, converted);
      const problems = allProblems({ root: stage, skills: NO_SKILLS, pluginIds: new Set() });
      if (problems.length === 0) break;
      const bad = new Map();
      for (const problem of problems) {
        const slug = PROBLEM_ENTRY.exec(problem)?.[2];
        if (!slug) fail(problems.join('\n'));
        bad.set(slug, [...(bad.get(slug) ?? []), problem]);
      }
      const drop = (entries) => entries.filter((entry) => {
        const reasons = bad.get(entry.manifest.slug) ?? (entry.manifest.kind === 'team' && entry.manifest.members.some((slug) => bad.has(slug))
          ? ['成员没有通过检查'] : null);
        if (reasons) converted.skipped.push({ path: entry.manifest.source.path, reason: reasons.join('; ') });
        return !reasons;
      });
      converted.companions = drop(converted.companions);
      converted.teams = drop(converted.teams);
    }
    mkdirSync(path.join(out, 'companions'), { recursive: true });
    mkdirSync(path.join(out, 'teams'), { recursive: true });
    const noOpenSkills = () => fail('community companions carry no open-source skills');
    for (const { kind, slug } of result.publish) {
      if (kind === 'companion') packageCompanion(slug, path.join(out, 'companions', `${slug}.zip`), { root: stage, skills: NO_SKILLS, pluginIds: new Set(), openSkill: noOpenSkills });
      else packageTeam(slug, path.join(out, 'teams', `${slug}.zip`), { root: stage });
    }
    const summary = { commit: head, publish: result.publish, delist: result.delist, skipped: converted.skipped, warnings: converted.warnings };
    writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify(summary, null, 2)}\n`);
    writeFileSync(path.join(out, 'lock.json'), `${JSON.stringify(result.lock, null, 2)}\n`);
    writeFileSync(path.join(out, 'reserved.json'), `${JSON.stringify(result.reserved, null, 2)}\n`);
    return { ...summary, lock: result.lock, companions: converted.companions.length, teams: converted.teams.length };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function markdown(result, repository) {
  const lines = [
    `## ${repository}@${result.commit.slice(0, 7)}`,
    '',
    `${result.companions} companions and ${result.teams} teams converted; ${result.publish.length} to publish, ${result.delist.length} to take off the market.`,
  ];
  if (result.publish.length > 0) lines.push('', '### Publish', '', ...result.publish.map((item) => `- ${item.kind} \`${item.slug}\` ${item.version}`));
  if (result.delist.length > 0) lines.push('', '### Take off the market', '', ...result.delist.map((slug) => `- \`${slug}\``));
  if (result.skipped.length > 0) lines.push('', '### Not listed', '', ...result.skipped.map((item) => `- \`${item.path}\`: ${item.reason}`));
  if (result.warnings.length > 0) lines.push('', '### Warnings', '', ...result.warnings.map((warning) => `- ${warning}`));
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, out, ...flags] = process.argv.slice(2);
  try {
    if (command !== 'plan' || !out) fail('usage: convert.mjs plan <out> [--all] [--url <git url>]');
    const urlFlag = flags.indexOf('--url');
    const lock = readLock();
    const result = plan(path.resolve(out), { all: flags.includes('--all'), url: urlFlag >= 0 ? flags[urlFlag + 1] : undefined, lock });
    const report = markdown(result, lock.repository);
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
