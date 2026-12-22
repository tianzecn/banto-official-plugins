#!/usr/bin/env node
// Brings upstream's official plugins into this fork: a three-way merge from the
// upstream commit recorded in upstream.json to a newer one, as one ordinary
// commit on the current branch.
//
// It is not a git merge commit because the workflow token may not push commits
// that touch .github/workflows, and upstream's history does. For the same reason
// (and because they publish to Cindy's market) .github/workflows stays Banto's:
// upstream's changes there are left out.
//
// Usage: upstream.mjs merge <upstream-commit> <report.json>
//   exits 1 with the conflicting files listed when a person has to merge.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RECORD = '.github/banto-official/upstream.json';
const WORKFLOWS = '.github/workflows';

function run(cwd, args, { env, input } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  }).trim();
}

/** Applies `edit` to a throwaway index holding `tree` and returns the resulting tree. */
function editTree(cwd, tree, edit) {
  const directory = mkdtempSync(path.join(tmpdir(), 'banto-upstream-'));
  const env = { GIT_INDEX_FILE: path.join(directory, 'index') };
  try {
    run(cwd, ['read-tree', tree], { env });
    edit((args, input) => run(cwd, args, { env, input }));
    return run(cwd, ['write-tree'], { env });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Upstream's tree at `commit` with the workflows it had at `base`, so they never count as changed. */
function withoutWorkflowChanges(cwd, commit, base) {
  return editTree(cwd, `${commit}^{tree}`, (index) => {
    index(['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', WORKFLOWS]);
    if (run(cwd, ['ls-tree', base, '--', WORKFLOWS])) index(['read-tree', `--prefix=${WORKFLOWS}/`, `${base}:${WORKFLOWS}`]);
  });
}

function mergeTrees(cwd, base, ours, theirs) {
  try {
    return { tree: run(cwd, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, ours, theirs]), conflicts: [] };
  } catch (error) {
    if (error.status !== 1) throw error;
    const [, ...files] = error.stdout.trim().split('\n');
    return { tree: null, conflicts: files };
  }
}

export function mergeUpstream(cwd, target) {
  if (run(cwd, ['status', '--porcelain', '--untracked-files=no'])) throw new Error('The working tree has uncommitted changes');
  const commit = run(cwd, ['rev-parse', '--verify', `${target}^{commit}`]);
  const record = JSON.parse(readFileSync(path.join(cwd, RECORD), 'utf8'));
  if (commit === record.commit) return { from: record.commit, to: commit, changed: false, conflicts: [] };
  try {
    run(cwd, ['merge-base', '--is-ancestor', record.commit, commit]);
  } catch {
    throw new Error(`Upstream ${commit} does not contain ${record.commit}, the commit merged last: upstream rewrote its history`);
  }
  const { tree, conflicts } = mergeTrees(cwd, record.commit, 'HEAD', withoutWorkflowChanges(cwd, commit, record.commit));
  if (conflicts.length > 0) return { from: record.commit, to: commit, changed: false, conflicts };

  const blob = run(cwd, ['hash-object', '-w', '--stdin'], { input: `${JSON.stringify({ ...record, commit }, null, 2)}\n` });
  const merged = editTree(cwd, tree, (index) => index(['update-index', '--cacheinfo', `100644,${blob},${RECORD}`]));
  const page = record.repository.replace(/\.git$/, '');
  const author = `${run(cwd, ['config', 'user.name'])} <${run(cwd, ['config', 'user.email'])}>`;
  const message = [
    `chore(sync): bring official plugins up to upstream ${commit.slice(0, 7)}`,
    `${page}/compare/${record.commit.slice(0, 12)}...${commit.slice(0, 12)}`,
    `Signed-off-by: ${author}`,
  ].join('\n\n');
  run(cwd, ['merge', '-q', '--ff-only', run(cwd, ['commit-tree', merged, '-p', 'HEAD'], { input: `${message}\n` })]);
  return { from: record.commit, to: commit, changed: true, conflicts: [] };
}

function main([command, target, report]) {
  if (command !== 'merge' || !target || !report) {
    console.error('usage: upstream.mjs merge <upstream-commit> <report.json>');
    process.exitCode = 2;
    return;
  }
  const result = mergeUpstream(process.cwd(), target);
  writeFileSync(report, `${JSON.stringify(result, null, 2)}\n`);
  if (result.conflicts.length > 0) {
    console.log(`::error::Upstream ${result.to.slice(0, 7)} conflicts with Banto's changes in: ${result.conflicts.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(result.changed ? `Merged upstream ${result.from.slice(0, 7)}...${result.to.slice(0, 7)}` : `Already at upstream ${result.to.slice(0, 7)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
