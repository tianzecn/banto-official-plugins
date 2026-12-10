#!/usr/bin/env node
// Rewrites the user-visible "Cindy" brand to "Banto" in a packaged plugin
// archive, after .github/scripts/package-plugin.sh built it and before it is
// published to the Banto plugin market.
//
// The source stays identical to the upstream official plugins, so upstream
// changes merge cleanly and new upstream text is branded on its next publish.
// Only text people read is touched:
// - JSON: string values (never keys), e.g. ghost.json, locales/*.json;
// - JavaScript: string and template literals (never identifiers or comments);
// - HTML: text, title/aria-label/alt/placeholder attributes and inline scripts;
// - Markdown: prose, outside code blocks and code spans.
// Third-party, native, build, test and legal files are left as they are.
//
// This file is listed in resolve-plugin-version.mjs SHARED_PACKAGE_FILES and in
// the publish workflow's shared package files: changing it republishes every
// plugin with a new patch version.
//
// Usage: brand.mjs <archive.cindy> [--report]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tokenizer, tokTypes } from 'acorn';
import { BROWSER_PLUGIN_ID, brandBrowserPlugin, loadIdentity } from './browser/browser.mjs';

const BRAND = 'Banto';

// "Cindy" as a word, except where the name belongs to something that keeps it:
// header names, file names and user agents (X-Cindy-Clipboard, Cindy.exe,
// Cindy Ping.app, TC-Chengxin-Cindy/1); the Chrome extension the browser
// plugin connects to, published in the Chrome Web Store as Cindy, and the tab
// group it creates (Cindy Chrome, Cindy automation); and Cindy release numbers
// (Cindy 0.1.68), which are not Banto's.
const CINDY = /(?<![\w\-./@])Cindy(?![\w\-/@]|\.(?:app|exe)\b| (?:Chrome|automation)\b| Ping\.app\b| v?\d)/g;


const SKIPPED_DIRECTORIES = new Set([
  '__tests__',
  'docs',
  'extension',
  'native',
  'native-host',
  'node_modules',
  'scripts',
  'source',
  'test',
  'tests',
  'vendor',
]);
const SKIPPED_FILES = /^(?:package(?:-lock)?\.json|VERIFICATION\.json|UPSTREAM\.json|NETWORK-INVENTORY\.json|TRADEMARKS[^/]*|[^/]*(?:LICENSE|NOTICE)[^/]*)$/i;
const BRANDED_ATTRIBUTES = /(\s(?:title|aria-label|alt|placeholder)\s*=\s*)("[^"]*"|'[^']*')/gi;

export function brandText(text) {
  return text.replace(CINDY, BRAND);
}

export function entryKind(entryPath) {
  const segments = entryPath.split('/');
  const name = segments.at(-1);
  if (segments.slice(0, -1).some((segment) => SKIPPED_DIRECTORIES.has(segment))) return null;
  if (SKIPPED_FILES.test(name) || /\.patch(?:\.|$)/.test(name)) return null;
  if (/\.json$/i.test(name)) return 'json';
  if (/\.(?:js|mjs|cjs)$/i.test(name)) return 'js';
  if (/\.html?$/i.test(name)) return 'html';
  if (/\.md$/i.test(name)) return 'markdown';
  return null;
}

function applyEdits(source, edits) {
  let result = source;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}

// String and template literals of JavaScript or JSON source. A string followed
// by a colon is an object key and stays, unless it follows a question mark:
// then it is the first branch of a conditional (cond ? 'Cindy' : '').
export function brandScript(source, changes = [], rename = brandText) {
  let tokens;
  try {
    tokens = [...tokenizer(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })];
  } catch {
    tokens = [...tokenizer(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true })];
  }
  const edits = [];
  tokens.forEach((token, index) => {
    const literal = token.type === tokTypes.string || token.type === tokTypes.template;
    const objectKey = tokens[index + 1]?.type === tokTypes.colon && tokens[index - 1]?.type !== tokTypes.question;
    if (!literal || objectKey) return;
    const raw = source.slice(token.start, token.end);
    const branded = rename(raw);
    if (branded === raw) return;
    edits.push({ start: token.start, end: token.end, text: branded });
    changes.push({ offset: token.start, before: raw });
  });
  return applyEdits(source, edits);
}

export function brandMarkdown(source, changes = [], rename = brandText) {
  const lines = source.split('\n');
  let fence = null;
  let offset = 0;
  const out = lines.map((line) => {
    const lineOffset = offset;
    offset += line.length + 1;
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      return line;
    }
    if (marker) {
      fence = marker[1];
      return line;
    }
    return line
      .split(/(`+[^`]*`+)/)
      .map((part, index) => {
        if (index % 2 === 1) return part;
        const branded = rename(part);
        if (branded !== part) changes.push({ offset: lineOffset, before: line });
        return branded;
      })
      .join('');
  });
  return out.join('\n');
}

export function brandHtml(source, changes = [], rename = brandText) {
  const parts = source.split(/(<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<[^>]*>)/i);
  let offset = 0;
  return parts
    .map((part, index) => {
      const partOffset = offset;
      offset += part.length;
      const record = (branded) => {
        if (branded !== part) changes.push({ offset: partOffset, before: part.slice(0, 200) });
        return branded;
      };
      if (index % 2 === 0) return record(rename(part));
      if (part.startsWith('<!--') || /^<style\b/i.test(part)) return part;
      const script = /^(<script\b([^>]*)>)([\s\S]*?)(<\/script\s*>)$/i.exec(part);
      if (script) {
        if (/\bsrc\s*=/i.test(script[2]) || !script[3].trim()) return part;
        const scriptChanges = [];
        const branded = brandScript(script[3], scriptChanges, rename);
        for (const change of scriptChanges) {
          changes.push({ offset: partOffset + script[1].length + change.offset, before: change.before });
        }
        return script[1] + branded + script[4];
      }
      return record(part.replace(BRANDED_ATTRIBUTES, (_match, name, value) => name + rename(value)));
    })
    .join('');
}

const BRANDERS = { json: brandScript, js: brandScript, html: brandHtml, markdown: brandMarkdown };

export function brandEntry(entryPath, source, changes = [], rename = brandText, kind = entryKind(entryPath)) {
  return kind ? BRANDERS[kind](source, changes, rename) : source;
}

function lineOf(source, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (source.charCodeAt(index) === 10) line += 1;
  return line;
}

function listFiles(root, relative = '') {
  const files = [];
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(root, child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

export function brandArchive(archive, { report = false } = {}) {
  const absolute = path.resolve(archive);
  const stage = mkdtempSync(path.join(tmpdir(), 'banto-brand-'));
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    execFileSync('unzip', ['-q', '-o', absolute, '-d', stage]);
    const pluginId = JSON.parse(readFileSync(path.join(stage, 'ghost.json'), 'utf8')).id;
    if (pluginId === BROWSER_PLUGIN_ID) {
      // Banto's own browser extension identity, text and icons: browser/browser.mjs.
      const before = new Map(listFiles(stage).map((entry) => [entry, readFileSync(path.join(stage, entry))]));
      brandBrowserPlugin(stage, loadIdentity());
      const changed = [...before].filter(([entry, bytes]) => !bytes.equals(readFileSync(path.join(stage, entry)))).map(([entry]) => entry);
      for (let index = 0; index < changed.length; index += 200) {
        execFileSync('zip', ['-q', absolute, ...changed.slice(index, index + 200)], { cwd: stage });
      }
      console.log(`${path.basename(archive)}: branded ${pluginId} as Banto Chrome in ${changed.length} files`);
      return { files: changed.length, texts: changed.length };
    }
    const entries = execFileSync('unzip', ['-Z1', absolute], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n')
      .filter((entry) => entry && !entry.endsWith('/') && entryKind(entry));
    const changed = [];
    let count = 0;
    for (const entry of entries) {
      const file = path.join(stage, entry);
      let source;
      try {
        source = decoder.decode(readFileSync(file));
      } catch {
        continue;
      }
      const changes = [];
      let branded;
      try {
        branded = brandEntry(entry, source, changes);
      } catch (error) {
        console.warn(`${path.basename(archive)}: left ${entry} unbranded: ${error.message}`);
        continue;
      }
      if (branded === source) continue;
      writeFileSync(file, branded);
      changed.push(entry);
      count += changes.length;
      if (report) {
        for (const change of changes) {
          console.log(`${entry}:${lineOf(source, change.offset)}: ${change.before.replace(/\s+/g, ' ').slice(0, 160)}`);
        }
      }
    }
    for (let index = 0; index < changed.length; index += 200) {
      execFileSync('zip', ['-q', absolute, ...changed.slice(index, index + 200)], { cwd: stage });
    }
    console.log(`${path.basename(archive)}: branded ${count} texts in ${changed.length} files`);
    return { files: changed.length, texts: count };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const archive = args.find((arg) => !arg.startsWith('--'));
  if (!archive) {
    console.error('usage: brand.mjs <archive.cindy> [--report]');
    process.exit(1);
  }
  brandArchive(archive, { report: args.includes('--report') });
}
