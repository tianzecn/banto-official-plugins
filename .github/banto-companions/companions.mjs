#!/usr/bin/env node
// Companions and companion teams of the Banto companion market ("发现伙伴" in
// the Banto desktop). Each companion is a directory companions/<slug>/ written
// for Banto: companion.json (its market listing and the company template
// fields), IDENTITY.md, an optional RULES.md and skills/<slug>/ for each skill
// written with it. A companion may also carry open-source skills of the skill
// market by naming their skills.json slugs in "openSkills": CI packages those at
// the commit skills.json pins, with their license, and credits them in the
// packaged companion.json. A team is companion-teams/<slug>/: team.json (its
// listing, the market companions it adds and the name of the company group it
// makes) and, under files/, the notes put into that group's shared files.
//
// CI packages the companions and teams that changed and publishes them to
// banto-server (POST /api/companion-publish/releases), companions before teams,
// as a team needs its members listed first. The server takes a package only for
// a newer version, so changing a companion means raising its "version". File
// times are fixed, so the same content always packages to the same bytes.
//
// Usage:
//   companions.mjs validate                              check every companion and team
//   companions.mjs list                                  print "companion <slug>" and "team <slug>" lines
//   companions.mjs changed <before> <after>              the companions and teams to publish, as JSON
//   companions.mjs package companion <slug> <out.zip>    package a companion
//   companions.mjs package team <slug> <out.zip>         package a team
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMIT, REPOSITORY, VERSION, fail, git, officialPluginIds, zipFiles } from '../banto-community/community.mjs';
import { frontmatter, packageSkill, readSkills } from '../banto-skills/skills.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const COMPANIONS = 'companions';
export const TEAMS = 'companion-teams';
// A change to the packager repackages everything.
const PACKAGERS = ['.github/banto-companions/companions.mjs', '.github/banto-skills/skills.mjs', '.github/banto-community/community.mjs'];

// The categories banto-server lists (src/companion_market/content.ts there).
export const CATEGORIES = new Set(['business', 'content', 'development', 'finance', 'operations', 'lifestyle']);
const LOCALES = ['zh-CN', 'zh-TW', 'en'];
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const GHOST_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TEAM_FILE = /^[^/\\\0-\x1f]{1,100}\.(md|txt)$/;
const CINDY_AVATAR = /^cindy:\/\/avatar\/[a-z0-9](?:[a-z0-9/-]{0,79})$/;
const EMOJI = /^\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*$/u;
const FIXED_TIME = Date.UTC(2026, 0, 1) / 1000;
const LICENSE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;

// banto-server's limits for a company companion (src/company/companions.ts, companion_files.ts).
const LIMITS = {
  name: 64,
  description: 2000,
  identity: 12000,
  rules: 12000,
  welcome: 1000,
  prompts: 6,
  promptTitle: 64,
  prompt: 2000,
  skills: 10,
  skillSource: 64 * 1024,
  fileBytes: 2 * 1024 * 1024,
  entryBytes: 16 * 1024 * 1024,
  entryFiles: 200,
  plugins: 6,
  members: 10,
  teamFiles: 5,
  teamFileBytes: 128 * 1024,
  groupName: 40,
  listingName: 64,
  listingSummary: 200,
  changeNote: 2000,
};

const COMPANION_FIELDS = new Set(['schemaVersion', 'kind', 'slug', 'version', 'categories', 'listing', 'changeNote', 'plugins', 'openSkills', 'template', 'source']);
const TEAM_FIELDS = new Set(['schemaVersion', 'kind', 'slug', 'version', 'categories', 'listing', 'changeNote', 'members', 'group', 'files', 'source']);
const SOURCE_FIELDS = ['repository', 'path', 'commit', 'license', 'author'];
const TEMPLATE_FIELDS = new Set(['name', 'description', 'avatar', 'welcome', 'permissions', 'toolsets', 'connectors', 'skills']);
const COMPANION_FILES = new Set(['companion.json', 'IDENTITY.md', 'RULES.md']);

const isText = (value, max, min = 1) => typeof value === 'string' && value.trim().length >= min && value.length <= max;
const unique = (list) => new Set(list).size === list.length;

function directories(root, parent) {
  const base = path.join(root, parent);
  if (!existsSync(base)) return [];
  return readdirSync(base).filter((name) => !name.startsWith('.') && statSync(path.join(base, name)).isDirectory()).sort();
}

export function companionSlugs(root = ROOT) {
  return directories(root, COMPANIONS);
}

export function teamSlugs(root = ROOT) {
  return directories(root, TEAMS);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Every file under `directory`, relative and sorted; dot files are reported, not skipped. */
function filesUnder(directory, prefix = '') {
  const files = [];
  for (const name of readdirSync(directory).sort()) {
    const absolute = path.join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) fail(`${relative} is a symbolic link`);
    if (stat.isDirectory()) files.push(...filesUnder(absolute, relative));
    else files.push(relative);
  }
  return files;
}

function listingProblems(where, listing) {
  if (!listing || typeof listing !== 'object') return [`${where}.listing: must name the companion in ${LOCALES.join(', ')}`];
  const problems = [];
  for (const key of Object.keys(listing)) if (!LOCALES.includes(key)) problems.push(`${where}.listing: unknown locale ${key}`);
  for (const locale of LOCALES) {
    const entry = listing[locale];
    if (!entry || typeof entry !== 'object' || Object.keys(entry).some((key) => key !== 'name' && key !== 'summary')
      || !isText(entry.name, LIMITS.listingName) || !isText(entry.summary, LIMITS.listingSummary)) {
      problems.push(`${where}.listing.${locale}: needs a name of at most ${LIMITS.listingName} and a summary of at most ${LIMITS.listingSummary} characters`);
    }
  }
  return problems;
}

function commonProblems(where, slug, manifest, kind) {
  const problems = [];
  if (manifest.schemaVersion !== 1) problems.push(`${where}.schemaVersion: must be 1`);
  if (manifest.kind !== kind) problems.push(`${where}.kind: must be "${kind}"`);
  if (!SLUG.test(slug)) problems.push(`${where}: the directory name is not a valid slug`);
  if (manifest.slug !== slug) problems.push(`${where}.slug: must be the directory name ${slug}`);
  if (!VERSION.test(manifest.version ?? '')) problems.push(`${where}.version: must be an x.y.z version`);
  const categories = manifest.categories;
  if (!Array.isArray(categories) || categories.length < 1 || categories.length > 2 || !unique(categories)
    || !categories.every((category) => CATEGORIES.has(category))) {
    problems.push(`${where}.categories: must list one or two different categories of ${[...CATEGORIES].join(', ')}`);
  }
  problems.push(...listingProblems(where, manifest.listing));
  if (!isText(manifest.changeNote, LIMITS.changeNote)) problems.push(`${where}.changeNote: must say what this version changes`);
  const source = manifest.source;
  if (source !== undefined && (!source || typeof source !== 'object' || Object.keys(source).some((key) => !SOURCE_FIELDS.includes(key))
    || !REPOSITORY.test(source.repository ?? '') || !isText(source.path, 512) || !COMMIT.test(source.commit ?? '')
    || !LICENSE.test(source.license ?? '') || !isText(source.author, 200))) {
    problems.push(`${where}.source: a community entry needs its repository, path, commit, license and author`);
  }
  return problems;
}

function avatarProblem(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && (CINDY_AVATAR.test(value) || EMOJI.test(value))) return null;
  return 'must be one emoji or a built-in cindy://avatar/…';
}

function templateProblems(where, template) {
  if (!template || typeof template !== 'object' || Array.isArray(template)) return [`${where}.template: must be an object`];
  const problems = [];
  for (const key of Object.keys(template)) {
    if (!TEMPLATE_FIELDS.has(key)) problems.push(`${where}.template: unknown field ${key} (the identity and rules are IDENTITY.md and RULES.md)`);
  }
  if (!isText(template.name, LIMITS.name)) problems.push(`${where}.template.name: must be 1 to ${LIMITS.name} characters`);
  if (template.description !== undefined && !isText(template.description, LIMITS.description, 0)) {
    problems.push(`${where}.template.description: must be at most ${LIMITS.description} characters`);
  }
  const avatar = avatarProblem(template.avatar);
  if (avatar) problems.push(`${where}.template.avatar: ${avatar}`);
  if (template.permissions !== undefined && template.permissions !== null && !['ask', 'auto', 'trusted'].includes(template.permissions)) {
    problems.push(`${where}.template.permissions: must be ask, auto or trusted`);
  }
  const welcome = template.welcome;
  if (welcome !== undefined && welcome !== null) {
    if (typeof welcome !== 'object' || !isText(welcome.message, LIMITS.welcome, 0) || !Array.isArray(welcome.prompts)
      || welcome.prompts.length > LIMITS.prompts
      || !welcome.prompts.every((item) => item && isText(item.title, LIMITS.promptTitle) && isText(item.prompt, LIMITS.prompt)
        && Object.keys(item).every((key) => key === 'title' || key === 'prompt'))) {
      problems.push(`${where}.template.welcome: needs a message and at most ${LIMITS.prompts} prompts with a title and a prompt`);
    }
  }
  const skills = template.skills;
  if (!Array.isArray(skills) || skills.length > LIMITS.skills
    || !skills.every((item) => item && SLUG.test(item.slug ?? '') && Object.keys(item).every((key) => key === 'slug' || key === 'enabled')
      && (item.enabled === undefined || typeof item.enabled === 'boolean'))
    || !unique(skills.map((item) => item.slug))) {
    problems.push(`${where}.template.skills: must list at most ${LIMITS.skills} different skills as { "slug" }`);
  }
  return problems;
}

/** Problems of one companion directory against skills.json and the official plugin ids. */
export function companionProblems(slug, { root = ROOT, skills = readSkills(), pluginIds = officialPluginIds(root) } = {}) {
  const directory = path.join(root, COMPANIONS, slug);
  const where = `${COMPANIONS}/${slug}`;
  if (!existsSync(path.join(directory, 'companion.json'))) return [`${where}: companion.json is missing`];
  let manifest;
  try {
    manifest = readJson(path.join(directory, 'companion.json'));
  } catch (error) {
    return [`${where}/companion.json: ${error.message}`];
  }
  const problems = commonProblems(where, slug, manifest, 'companion');
  for (const key of Object.keys(manifest)) if (!COMPANION_FIELDS.has(key)) problems.push(`${where}: unknown field ${key}`);
  const plugins = manifest.plugins ?? [];
  if (!Array.isArray(plugins) || plugins.length > LIMITS.plugins || !unique(plugins) || !plugins.every((id) => GHOST_ID.test(id))) {
    problems.push(`${where}.plugins: must list at most ${LIMITS.plugins} different plugin ids`);
  } else {
    for (const id of plugins) if (!pluginIds.has(id)) problems.push(`${where}.plugins: ${id} is not an official plugin of this repository`);
  }
  const openSkills = manifest.openSkills ?? [];
  if (!Array.isArray(openSkills) || !unique(openSkills)) problems.push(`${where}.openSkills: must list different skills.json slugs`);
  problems.push(...templateProblems(where, manifest.template));
  if (problems.length > 0) return problems;

  let files;
  try {
    files = filesUnder(directory);
  } catch (error) {
    return [`${where}: ${error.message}`];
  }
  const own = new Set(directories(directory, 'skills'));
  const named = manifest.template.skills.map((item) => item.slug);
  for (const file of files) {
    const [top, skill] = file.split('/');
    if (path.posix.basename(file).startsWith('.')) problems.push(`${where}/${file}: dot files are not packaged; remove it`);
    else if (!COMPANION_FILES.has(file) && !(top === 'skills' && skill && own.has(skill) && file.split('/').length > 2)) {
      problems.push(`${where}/${file}: does not belong in a companion`);
    }
  }
  if (!existsSync(path.join(directory, 'IDENTITY.md'))) problems.push(`${where}: IDENTITY.md is missing`);
  else if (!isText(readFileSync(path.join(directory, 'IDENTITY.md'), 'utf8'), LIMITS.identity)) {
    problems.push(`${where}/IDENTITY.md: must be 1 to ${LIMITS.identity} characters`);
  }
  if (existsSync(path.join(directory, 'RULES.md')) && !isText(readFileSync(path.join(directory, 'RULES.md'), 'utf8'), LIMITS.rules)) {
    problems.push(`${where}/RULES.md: must be 1 to ${LIMITS.rules} characters`);
  }
  for (const skill of own) {
    if (!named.includes(skill)) problems.push(`${where}/skills/${skill}: not listed in template.skills`);
    if (openSkills.includes(skill)) problems.push(`${where}/skills/${skill}: also named in openSkills`);
    const source = path.join(directory, 'skills', skill, 'SKILL.md');
    if (!existsSync(source)) {
      problems.push(`${where}/skills/${skill}: SKILL.md is missing`);
      continue;
    }
    const text = readFileSync(source, 'utf8');
    const fields = frontmatter(text);
    if (!fields.name || !fields.description) problems.push(`${where}/skills/${skill}/SKILL.md: needs YAML frontmatter with a name and a description`);
    if (Buffer.byteLength(text) > LIMITS.skillSource) problems.push(`${where}/skills/${skill}/SKILL.md: larger than ${LIMITS.skillSource} bytes`);
  }
  for (const skill of openSkills) {
    if (!skills.skills?.[skill]) problems.push(`${where}.openSkills: ${skill} is not in skills.json`);
    if (!named.includes(skill)) problems.push(`${where}.openSkills: ${skill} is not listed in template.skills`);
  }
  for (const skill of named) {
    if (!own.has(skill) && !openSkills.includes(skill)) problems.push(`${where}.template.skills: ${skill} is neither in skills/ nor in openSkills`);
  }
  return problems;
}

/** Problems of one team directory; `companions` are the companion slugs of the repository. */
export function teamProblems(slug, { root = ROOT, companions = new Set(companionSlugs(root)) } = {}) {
  const directory = path.join(root, TEAMS, slug);
  const where = `${TEAMS}/${slug}`;
  if (!existsSync(path.join(directory, 'team.json'))) return [`${where}: team.json is missing`];
  let manifest;
  try {
    manifest = readJson(path.join(directory, 'team.json'));
  } catch (error) {
    return [`${where}/team.json: ${error.message}`];
  }
  const problems = commonProblems(where, slug, manifest, 'team');
  for (const key of Object.keys(manifest)) if (!TEAM_FIELDS.has(key)) problems.push(`${where}: unknown field ${key}`);
  const members = manifest.members;
  if (!Array.isArray(members) || members.length < 2 || members.length > LIMITS.members || !unique(members)) {
    problems.push(`${where}.members: must list 2 to ${LIMITS.members} different companions`);
  } else {
    for (const member of members) if (!companions.has(member)) problems.push(`${where}.members: ${member} is not a companion of ${COMPANIONS}/`);
  }
  const group = manifest.group;
  if (!group || typeof group !== 'object' || Object.keys(group).some((key) => key !== 'name') || !isText(group.name, LIMITS.groupName)) {
    problems.push(`${where}.group: needs a name of at most ${LIMITS.groupName} characters`);
  }
  const listed = manifest.files ?? [];
  if (!Array.isArray(listed) || listed.length > LIMITS.teamFiles || !unique(listed) || !listed.every((name) => TEAM_FILE.test(name))) {
    problems.push(`${where}.files: must list at most ${LIMITS.teamFiles} different .md or .txt file names`);
    return problems;
  }
  let files;
  try {
    files = filesUnder(directory);
  } catch (error) {
    return [...problems, `${where}: ${error.message}`];
  }
  for (const file of files) {
    if (file !== 'team.json' && !(file.startsWith('files/') && listed.includes(file.slice('files/'.length)))) {
      problems.push(`${where}/${file}: does not belong in a team`);
    }
  }
  for (const name of listed) {
    const file = path.join(directory, 'files', name);
    if (!existsSync(file)) problems.push(`${where}/files/${name}: listed in team.json but missing`);
    else if (statSync(file).size > LIMITS.teamFileBytes) problems.push(`${where}/files/${name}: larger than ${LIMITS.teamFileBytes} bytes`);
  }
  return problems;
}

export function allProblems(options = {}) {
  const root = options.root ?? ROOT;
  const shared = { root, skills: options.skills ?? readSkills(), pluginIds: options.pluginIds ?? officialPluginIds(root) };
  const companions = companionSlugs(root);
  const teams = teamSlugs(root);
  return [
    ...companions.flatMap((slug) => companionProblems(slug, shared)),
    ...teams.flatMap((slug) => teamProblems(slug, { root, companions: new Set(companions) })),
    ...teams.filter((slug) => companions.includes(slug)).map((slug) => `${TEAMS}/${slug}: a companion already uses this slug`),
  ];
}

function packagedCompanionManifest(manifest, skills) {
  const credits = (manifest.openSkills ?? []).map((slug) => {
    const entry = skills.skills[slug];
    return { skill: slug, repository: entry.repository, path: entry.path, commit: entry.commit, license: entry.license, author: entry.author };
  });
  return {
    schemaVersion: 1,
    kind: 'companion',
    slug: manifest.slug,
    version: manifest.version,
    categories: manifest.categories,
    listing: manifest.listing,
    changeNote: manifest.changeNote,
    plugins: manifest.plugins ?? [],
    credits,
    ...(manifest.source ? { source: manifest.source } : {}),
    template: manifest.template,
  };
}

function copyInto(source, target) {
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  chmodSync(target, (statSync(source).mode & 0o111) !== 0 ? 0o755 : 0o644);
}

function seal(stage, files, output) {
  for (const file of files) utimesSync(path.join(stage, file), FIXED_TIME, FIXED_TIME);
  const absolute = path.resolve(output);
  rmSync(absolute, { force: true });
  zipFiles(absolute, stage, files);
  return { files: files.length, bytes: statSync(absolute).size };
}

/**
 * Packages companions/<slug>/ to `output`. `openSkill(slug, zip)` writes the market package of an open-source
 * skill (by default `packageSkill`, which fetches its pinned commit).
 */
export function packageCompanion(slug, output, options = {}) {
  const root = options.root ?? ROOT;
  const skills = options.skills ?? readSkills();
  const openSkill = options.openSkill ?? ((name, zip) => packageSkill(name, zip, skills));
  const problems = companionProblems(slug, { root, skills, pluginIds: options.pluginIds ?? officialPluginIds(root) });
  if (problems.length > 0) fail(problems.join('\n'));
  const directory = path.join(root, COMPANIONS, slug);
  const manifest = readJson(path.join(directory, 'companion.json'));
  const work = mkdtempSync(path.join(tmpdir(), 'banto-companion-'));
  try {
    const stage = path.join(work, 'stage');
    mkdirSync(stage);
    writeFileSync(path.join(stage, 'companion.json'), `${JSON.stringify(packagedCompanionManifest(manifest, skills), null, 2)}\n`);
    for (const file of filesUnder(directory).filter((name) => name !== 'companion.json')) copyInto(path.join(directory, file), path.join(stage, file));
    for (const name of manifest.openSkills ?? []) {
      const zip = path.join(work, `${name}.zip`);
      openSkill(name, zip);
      const target = path.join(stage, 'skills', name);
      mkdirSync(target, { recursive: true });
      execFileSync('unzip', ['-q', zip, '-d', target]);
      for (const file of filesUnder(target)) chmodSync(path.join(target, file), (statSync(path.join(target, file)).mode & 0o111) !== 0 ? 0o755 : 0o644);
    }
    const files = filesUnder(stage);
    const skillFiles = files.filter((file) => file.startsWith('skills/'));
    const bytes = skillFiles.reduce((total, file) => total + statSync(path.join(stage, file)).size, 0);
    if (skillFiles.length > LIMITS.entryFiles) fail(`${slug}: its skills have ${skillFiles.length} files; a company companion takes at most ${LIMITS.entryFiles}`);
    if (bytes > LIMITS.entryBytes) fail(`${slug}: its skills have ${bytes} bytes; a company companion takes at most ${LIMITS.entryBytes}`);
    for (const file of skillFiles) {
      const size = statSync(path.join(stage, file)).size;
      if (size > LIMITS.fileBytes) fail(`${slug}: ${file} has ${size} bytes; a company companion's files take at most ${LIMITS.fileBytes}`);
    }
    for (const name of manifest.template.skills.map((item) => item.slug)) {
      if (statSync(path.join(stage, 'skills', name, 'SKILL.md')).size > LIMITS.skillSource) fail(`${slug}: skills/${name}/SKILL.md is larger than ${LIMITS.skillSource} bytes`);
    }
    const sealed = seal(stage, files, output);
    console.log(`companion ${slug} ${manifest.version}: ${sealed.files} files, ${sealed.bytes} bytes`);
    return sealed;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Packages companion-teams/<slug>/ to `output`. */
export function packageTeam(slug, output, options = {}) {
  const root = options.root ?? ROOT;
  const problems = teamProblems(slug, { root, companions: new Set(companionSlugs(root)) });
  if (problems.length > 0) fail(problems.join('\n'));
  const directory = path.join(root, TEAMS, slug);
  const manifest = readJson(path.join(directory, 'team.json'));
  const work = mkdtempSync(path.join(tmpdir(), 'banto-companion-team-'));
  try {
    const files = ['team.json', ...(manifest.files ?? []).map((name) => `files/${name}`)];
    for (const file of files) copyInto(path.join(directory, file), path.join(work, file));
    const sealed = seal(work, files, output);
    console.log(`team ${slug} ${manifest.version}: ${sealed.files} files, ${sealed.bytes} bytes`);
    return sealed;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function skillsAt(sha, root) {
  try {
    return JSON.parse(git(['-C', root, 'show', `${sha}:skills.json`])).skills ?? {};
  } catch {
    return {};
  }
}

function versionAt(sha, file, root) {
  try {
    return JSON.parse(git(['-C', root, 'show', `${sha}:${file}`])).version ?? null;
  } catch {
    return null;
  }
}

/**
 * The companions and teams a push from `before` to `after` changes: a changed directory, a changed skills.json entry
 * of one of its open-source skills, or a changed packager (everything). Without a usable `before`, everything.
 * `unbumped` names the entries whose own content changed while their version stayed the one already published,
 * which the market would refuse.
 */
export function changedSince(before, after, root = ROOT) {
  const everything = { companions: companionSlugs(root), teams: teamSlugs(root), unbumped: [] };
  if (!/^[0-9a-f]{40}$/i.test(before ?? '') || /^0{40}$/.test(before)) return everything;
  let changed;
  try {
    changed = git(['-C', root, 'diff', '--name-only', '--no-renames', '-z', before, after, '--', COMPANIONS, TEAMS, 'skills.json', ...PACKAGERS])
      .split('\0').filter(Boolean);
  } catch {
    return everything;
  }
  if (changed.some((file) => PACKAGERS.includes(file))) return { ...everything, unbumped: [] };
  const previous = skillsAt(before, root);
  const current = skillsAt(after, root);
  const touched = (parent, slug) => changed.some((file) => file.startsWith(`${parent}/${slug}/`));
  const companions = everything.companions.filter((slug) => {
    if (touched(COMPANIONS, slug)) return true;
    const manifest = readJson(path.join(root, COMPANIONS, slug, 'companion.json'));
    return (manifest.openSkills ?? []).some((skill) => JSON.stringify(previous[skill]) !== JSON.stringify(current[skill]));
  });
  const teams = everything.teams.filter((slug) => touched(TEAMS, slug));
  const unbumped = [
    ...companions.map((slug) => `${COMPANIONS}/${slug}/companion.json`),
    ...teams.map((slug) => `${TEAMS}/${slug}/team.json`),
  ].filter((file) => {
    const published = versionAt(before, file, root);
    return published !== null && published === readJson(path.join(root, file)).version;
  });
  return { companions, teams, unbumped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'validate') {
      const problems = allProblems();
      for (const problem of problems) console.error(problem);
      if (problems.length > 0) process.exit(1);
      console.log(`${companionSlugs().length} companions, ${teamSlugs().length} teams`);
    } else if (command === 'list') {
      for (const slug of companionSlugs()) console.log(`companion ${slug}`);
      for (const slug of teamSlugs()) console.log(`team ${slug}`);
    } else if (command === 'changed' && args.length === 2) {
      const { unbumped, ...changed } = changedSince(args[0], args[1]);
      for (const file of unbumped) console.error(`${file}: content changed but the version is the one already published; raise it`);
      if (unbumped.length > 0) process.exit(1);
      console.log(JSON.stringify(changed));
    } else if (command === 'package' && args[0] === 'companion' && args.length === 3) {
      packageCompanion(args[1], args[2]);
    } else if (command === 'package' && args[0] === 'team' && args.length === 3) {
      packageTeam(args[1], args[2]);
    } else {
      console.error('usage: companions.mjs validate | list | changed <before> <after> | package companion|team <slug> <out.zip>');
      process.exit(1);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
