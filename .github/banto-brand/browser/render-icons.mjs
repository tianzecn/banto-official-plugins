#!/usr/bin/env node
// Renders the Banto browser extension and plugin icons from icon-source/*.svg
// into icons/*.png with headless Chrome at device scale 1. Run it by hand after
// changing an SVG and commit the PNGs; CI only copies the committed PNGs.
//
// Usage: render-icons.mjs [path-to-chrome]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = import.meta.dirname;
const source = path.join(here, 'icon-source');
const output = path.join(here, 'icons');

// Output file -> [source SVG, pixel size]. Names match my-browser/extension/icons,
// except plugin.png, which replaces the plugin's assets/icon.png.
export const ICONS = Object.freeze({
  'mark-16.png': ['mark.svg', 16],
  'mark-24.png': ['mark.svg', 24],
  'mark-32.png': ['mark.svg', 32],
  'mark-48.png': ['mark.svg', 48],
  'mark-128.png': ['mark-store.svg', 128],
  '16.png': ['mark.svg', 16],
  '32.png': ['mark.svg', 32],
  '48.png': ['mark.svg', 48],
  '128.png': ['mark.svg', 128],
  'action-light-16.png': ['action-light.svg', 16],
  'action-light-24.png': ['action-light.svg', 24],
  'action-light-32.png': ['action-light.svg', 32],
  'action-dark-16.png': ['action-dark.svg', 16],
  'action-dark-24.png': ['action-dark.svg', 24],
  'action-dark-32.png': ['action-dark.svg', 32],
  'plugin.png': ['plugin.svg', 256],
});

function chromePath() {
  const candidates = [
    process.argv[2],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('Chrome not found; pass its path as the first argument.');
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const chrome = chromePath();
  const stage = mkdtempSync(path.join(tmpdir(), 'banto-icons-'));
  mkdirSync(output, { recursive: true });
  try {
    for (const [name, [svg, size]] of Object.entries(ICONS)) {
      const page = path.join(stage, name + '.html');
      const data = readFileSync(path.join(source, svg)).toString('base64');
      writeFileSync(
        page,
        `<!doctype html><html><body style="margin:0;background:transparent"><img style="display:block;width:${size}px;height:${size}px" src="data:image/svg+xml;base64,${data}"></body></html>`,
      );
      execFileSync(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--default-background-color=00000000',
        `--user-data-dir=${path.join(stage, 'profile')}`,
        `--window-size=${size},${size}`,
        `--screenshot=${path.join(output, name)}`,
        'file://' + page,
      ], { stdio: 'ignore' });
      console.log(`${name}: ${svg} at ${size}px`);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
