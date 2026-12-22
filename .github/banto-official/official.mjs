#!/usr/bin/env node
// Decides which official plugins Banto publishes, at which version, and which
// of them are installed for everyone. The plugins themselves are upstream's.
//
// policy.json (Banto's own rules):
// - blocked: never published, with the reason;
// - links: Cindy addresses any plugin may mention, plain website links;
// - reviewed: per plugin, the other Cindy addresses someone checked in each of
//   its files (`mentions`), and the files that decide what is sent there, by the
//   git blob that was read (`unchanged`). A plugin is held when it mentions a
//   Cindy address anywhere else, may connect to a Cindy host, signs in through
//   Cindy's OAuth broker (tokenBroker), or changed such a file: it may send
//   people's credentials to Cindy's servers. The version already published stays;
// - defaultInstalls: the only plugins installed without asking. Upstream's own
//   choice in provisioning.json does not apply here.
// Plugins upstream lists in .github/frozen-plugins.json are held as well.
//
// versions.json holds the version every plugin had on Banto at `commit`. Each
// later first-parent commit that changes a plugin's package takes its declared
// version when that is higher, and the next patch version otherwise, so what
// Banto publishes always moves forward.
//
// Usage:
//   official.mjs plan <out.json>              compare with the markets in $BANTO_PLUGIN_SERVERS
//   official.mjs provisioning <out.json>      the default installs to upload
//   official.mjs stamp <plugin> <archive>     write the Banto version into a package
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packageChanged } from '../scripts/plugin-release-scope.mjs';
import { compareStableSemver, parseStableSemver } from '../scripts/resolve-plugin-version.mjs';

const DIRECTORY = '.github/banto-official';
const FROZEN = '.github/frozen-plugins.json';
// Banto files that end up in packages: all of them, or one plugin's.
const BRANDING = '.github/banto-brand/brand.mjs';
const PLUGIN_BRANDING = { 'my-browser': ['.github/banto-brand/browser'] };

// Addresses on Cindy's domains, also when the code puts the host together ('.cindy.app/token'),
// and any other web address with cindy in the host name. JSON may escape the slashes.
const CINDY_FILES = 'cindy\\.(app|cn|com\\.cn)|(https?|wss?):[\\\\/]+[a-z0-9.-]*cindy';
const REST = String.raw`(?::\d+)?(?:[/?#][\w./?#=&%:-]*)?`;
const CINDY_ADDRESS = new RegExp(
  String.raw`(?<=\b(?:https?|wss?):\/\/)[a-z0-9.-]*cindy[a-z0-9.-]*${REST}`
  + String.raw`|(?<![a-z0-9-])(?:[.}-]|(?:[a-z0-9-]+\.)+)?cindy\.(?:app|cn|com\.cn)(?![a-z0-9-])${REST}`,
  'gi',
);
// The code appends something to the address.
const CONTINUED = /^(?:['"`]\s*\+|\$\{)/;
const CATALOG_ATTEMPTS = 3;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function readJson(cwd, ref, file) {
  return JSON.parse(git(cwd, 'show', `${ref}:${file}`));
}

function format(version) {
  return version.join('.');
}

export function loadPolicy(cwd = process.cwd()) {
  return JSON.parse(readFileSync(path.join(cwd, DIRECTORY, 'policy.json'), 'utf8'));
}

export function loadBaseline(cwd = process.cwd()) {
  return JSON.parse(readFileSync(path.join(cwd, DIRECTORY, 'versions.json'), 'utf8'));
}

export function pluginIds(cwd, ref = 'HEAD') {
  return git(cwd, 'ls-tree', '-r', '--name-only', '-z', ref)
    .split('\0')
    .filter((file) => /^[^/]+\/ghost\.json$/.test(file))
    .map((file) => path.posix.dirname(file))
    .sort();
}

function frozenPlugins(cwd, ref) {
  if (!git(cwd, 'ls-tree', '--name-only', ref, '--', FROZEN).trim()) return new Set();
  const { plugins } = readJson(cwd, ref, FROZEN);
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) throw new Error(`${FROZEN} has no "plugins" object`);
  return new Set(Object.keys(plugins));
}

/** Cindy addresses by plugin and file, without scheme and in lower case. */
function cindyMentions(cwd, ref) {
  let files = [];
  try {
    files = git(cwd, 'grep', '-a', '-l', '-i', '-z', '-E', '-e', CINDY_FILES, ref, '--', '*/*').split('\0').filter(Boolean);
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  const found = new Map();
  for (const object of files) {
    const [plugin, ...rest] = object.slice(ref.length + 1).split('/');
    const text = git(cwd, 'show', object).replaceAll('\\/', '/');
    const addresses = [...text.matchAll(CINDY_ADDRESS)].map((match) => {
      const address = match[0].toLowerCase().replace(/[.:?#]+$/, '');
      return CONTINUED.test(text.slice(match.index + match[0].length, match.index + match[0].length + 40)) ? `${address}…` : address;
    });
    if (!found.has(plugin)) found.set(plugin, []);
    found.get(plugin).push(...addresses.map((address) => ({ file: rest.join('/'), address })));
  }
  return found;
}

/** What the manifest itself asks for: hosts of Cindy's it may connect to, and Cindy's OAuth broker. */
function cindyAccess(manifest) {
  const found = [];
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'tokenBroker' && child) found.push(`tokenBroker ${typeof child === 'string' ? child : JSON.stringify(child)}`);
      else visit(child);
    }
  };
  visit(manifest);
  const hosts = manifest.network?.hosts;
  for (const host of Array.isArray(hosts) ? hosts : []) {
    if (/cindy/i.test(String(host))) found.push(`host ${String(host).toLowerCase()}`);
  }
  return found.map((address) => ({ file: 'ghost.json', address }));
}

function blobOf(cwd, ref, file) {
  return git(cwd, 'ls-tree', '--format=%(objectname)', ref, '--', file).trim() || null;
}

/** What nobody has checked yet in a plugin, as `<file>: <address>`. */
function unreviewed(cwd, ref, id, mentions, policy) {
  const review = policy.reviewed[id];
  const found = [...mentions, ...cindyAccess(readJson(cwd, ref, `${id}/ghost.json`))]
    .filter(({ file, address }) => !policy.links.includes(address) && !review?.mentions[file]?.includes(address))
    .map(({ file, address }) => `${file}: ${address}`);
  for (const [file, blob] of Object.entries(review?.unchanged ?? {})) {
    if (blobOf(cwd, ref, `${id}/${file}`) !== blob) found.push(`${file}: changed since it was checked`);
  }
  return [...new Set(found)].sort();
}

/** Why a plugin is not published: `blocked`, `frozen`, or `review` with what nobody has checked yet; null publishes it. */
export function holds(cwd, policy, ref = 'HEAD') {
  const frozen = frozenPlugins(cwd, ref);
  const mentions = cindyMentions(cwd, ref);
  return new Map(pluginIds(cwd, ref).map((id) => {
    if (Object.hasOwn(policy.blocked, id)) return [id, { kind: 'blocked', reason: policy.blocked[id] }];
    const unknown = unreviewed(cwd, ref, id, mentions.get(id) ?? [], policy);
    if (unknown.length > 0) return [id, { kind: 'review', reason: 'Uses Cindy services in a way nobody has checked', found: unknown }];
    if (frozen.has(id)) return [id, { kind: 'frozen', reason: `Frozen upstream (${FROZEN})` }];
    return [id, null];
  }));
}

export function bantoVersion(cwd, id, baseline, ref = 'HEAD') {
  const declared = (commit) => {
    let version;
    try {
      ({ version } = readJson(cwd, commit, `${id}/ghost.json`));
    } catch {
      return null;
    }
    return parseStableSemver(version);
  };
  const own = [BRANDING, ...(PLUGIN_BRANDING[id] ?? [])];
  let version = parseStableSemver(baseline.versions[id]);
  const commits = git(cwd, 'rev-list', '--first-parent', '--reverse', `${baseline.commit}..${ref}`, '--', id, ...own).split('\n').filter(Boolean);
  for (const commit of commits) {
    const next = declared(commit);
    if (!next) continue;
    const branded = git(cwd, 'diff', '--name-only', `${commit}^1`, commit, '--', ...own).trim() !== '';
    if (!branded && !packageChanged(id, `${commit}^1`, commit, cwd)) continue;
    version = version && compareStableSemver(next, version) <= 0 ? [version[0], version[1], version[2] + 1n] : next;
  }
  version ??= declared(ref);
  if (!version) throw new Error(`${id}: ghost.json has no major.minor.patch version`);
  return format(version);
}

/** What the server is asked to install: upstream's list, with Banto's choice of who gets each plugin. */
export function provisioning(cwd, policy, ref = 'HEAD') {
  const upstream = readJson(cwd, ref, 'provisioning.json').ghosts;
  return {
    ghosts: Object.fromEntries(pluginIds(cwd, ref).map((id) => [
      id,
      { ...upstream[id], audience: policy.defaultInstalls.includes(id) ? 'all' : { emails: [] } },
    ])),
  };
}

/** Official plugins and their newest versions on one market. No client version is sent, so nothing is left out for old clients. */
export async function marketVersions(server, request = fetch) {
  const read = async (url) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await request(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
      } catch (error) {
        if (attempt === CATALOG_ATTEMPTS) throw new Error(`${server}: reading the plugin market failed: ${error.message}`, { cause: error });
        await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
      }
    }
  };
  const versions = new Map();
  let cursor = null;
  do {
    const url = new URL('/api/plugins/catalog', server);
    url.search = new URLSearchParams({ scope: 'public', limit: '100', ...(cursor ? { cursor } : {}) });
    const page = await read(url);
    for (const plugin of page.plugins) {
      if (plugin.publisherKind === 'official') versions.set(plugin.ghostId, plugin.currentRelease.version);
    }
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return versions;
}

/** `markets`: the versions each reachable market lists. */
export function plan({ versions, held, markets }) {
  const publish = [];
  for (const [directory, version] of versions) {
    if (held.get(directory)) continue;
    const wanted = parseStableSemver(version);
    const listed = markets.map((market) => parseStableSemver(market.get(directory)));
    if (listed.every((current) => current && compareStableSemver(current, wanted) >= 0)) continue;
    publish.push({ directory, version, isNew: listed.every((current) => !current) });
  }
  return {
    publish,
    held: [...held].filter(([, hold]) => hold).map(([id, hold]) => ({ id, ...hold })),
    // Still on the market although upstream removed them.
    removed: [...new Set(markets.flatMap((market) => [...market.keys()]))].filter((id) => !versions.has(id)).sort(),
  };
}

function stamp(cwd, id, archive) {
  const version = bantoVersion(cwd, id, loadBaseline(cwd));
  const manifest = JSON.parse(execFileSync('unzip', ['-p', archive, 'ghost.json'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));
  const directory = mkdtempSync(path.join(tmpdir(), 'banto-version-'));
  try {
    const file = path.join(directory, 'ghost.json');
    writeFileSync(file, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
    execFileSync('zip', ['-q', '-j', archive, file]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return version;
}

async function main([command, ...args]) {
  const cwd = process.cwd();
  if (command === 'stamp' && args.length === 2) {
    console.log(`${args[0]}: Banto version ${stamp(cwd, args[0], args[1])}`);
    return;
  }
  if (command === 'provisioning' && args.length === 1) {
    writeFileSync(args[0], `${JSON.stringify(provisioning(cwd, loadPolicy(cwd)), null, 2)}\n`);
    return;
  }
  if (command === 'plan' && args.length === 1) {
    const servers = (process.env.BANTO_PLUGIN_SERVERS ?? '').split(/\s+/).filter(Boolean);
    if (servers.length === 0) throw new Error('BANTO_PLUGIN_SERVERS is not set');
    const baseline = loadBaseline(cwd);
    const held = holds(cwd, loadPolicy(cwd));
    const markets = await Promise.allSettled(servers.map((server) => marketVersions(server)));
    const failures = markets.filter(({ status }) => status === 'rejected').map(({ reason }) => reason.message);
    // One market being down must not keep updates from the other; publishing to it fails visibly later.
    if (failures.length === servers.length) throw new Error(failures.join('; '));
    for (const failure of failures) console.log(`::error::${failure}`);
    const result = {
      ...plan({
        versions: new Map([...held.keys()].map((id) => [id, bantoVersion(cwd, id, baseline)])),
        held,
        markets: markets.filter(({ status }) => status === 'fulfilled').map(({ value }) => value),
      }),
      unreachable: servers.filter((_, index) => markets[index].status === 'rejected'),
    };
    writeFileSync(args[0], `${JSON.stringify(result, null, 2)}\n`);
    const names = result.publish.map(({ directory, version, isNew }) => `${directory} ${version}${isNew ? ' (new)' : ''}`);
    console.log(names.length > 0 ? `To publish: ${names.join(', ')}` : 'Every official plugin is up to date');
    for (const { id, kind, reason, found } of result.held) {
      console.log(`${kind === 'review' ? '::warning::' : ''}Held (${kind}): ${id}: ${reason}${found ? `: ${found.join(', ')}` : ''}`);
    }
    if (result.removed.length > 0) console.log(`Removed upstream but still on the market: ${result.removed.join(', ')}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `plugins=${JSON.stringify(result.publish.map(({ directory }) => ({ directory })))}\n`);
    }
    return;
  }
  console.error('usage: official.mjs plan <out.json> | provisioning <out.json> | stamp <plugin> <archive>');
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
