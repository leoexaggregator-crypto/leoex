#!/usr/bin/env node
/**
 * Copies the seller app's web bundle into the iOS project.
 *
 * The iOS shell is a WKWebView around the same `www` as the Android APK and
 * the same one `ops/build-app-web.mjs` publishes to leoex.lk/app. Android's
 * copy is the original — it is the one edited — and this keeps the iOS one
 * honest. Xcode cannot follow a symlink into a build, and a second edited
 * copy would rot within a week, so it is a copy made by a script instead.
 *
 *   node ops/sync-ios-www.mjs           → copy, reporting what changed
 *   node ops/sync-ios-www.mjs --check   → exit 1 if they differ, change nothing
 *
 * Run it after editing `apps/seller-android/.../www`, before building the app.
 */
import { createHash } from 'node:crypto';
import { cp, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'apps/seller-android/app/src/main/assets/www');
const dest = join(root, 'apps/seller-ios/LeoexSeller/www');
const check = process.argv.includes('--check');

/** Every file under `dir`, keyed by its path relative to it, valued by digest. */
async function fingerprint(dir) {
  const out = new Map();
  async function walk(at) {
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return; // not there yet — the whole tree counts as missing
    }
    for (const entry of entries) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.set(relative(dir, full), createHash('sha1').update(await readFile(full)).digest('hex'));
    }
  }
  await walk(dir);
  return out;
}

const [a, b] = await Promise.all([fingerprint(src), fingerprint(dest)]);
const changed = [...a].filter(([path, hash]) => b.get(path) !== hash).map(([path]) => path);
const removed = [...b.keys()].filter((path) => !a.has(path));

if (!changed.length && !removed.length) {
  console.log('iOS www is already identical to the Android bundle.');
  process.exit(0);
}

if (check) {
  console.error('iOS www is out of date. Run: node ops/sync-ios-www.mjs');
  for (const path of changed) console.error(`  changed  ${path}`);
  for (const path of removed) console.error(`  removed  ${path}`);
  process.exit(1);
}

await rm(dest, { recursive: true, force: true });
await cp(src, dest, { recursive: true });
for (const path of changed) console.log(`  ${b.has(path) ? 'updated' : 'added  '}  ${path}`);
for (const path of removed) console.log(`  removed  ${path}`);
console.log(`\nCopied ${a.size} files into apps/seller-ios/LeoexSeller/www.`);
