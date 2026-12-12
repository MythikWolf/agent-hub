#!/usr/bin/env node
// One manifest for both CI and release preparation. No git, network or publishing side effects.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = /("version"\s*:\s*")([^"]+)(")/g;
const cargo = /(^version\s*=\s*")([^"]+)(")/gm;
const welcome = /(>v)([\d.]+)( · Local · Private<)/g;
const manifests = {
  'package.json': [json],
  'src/config.mjs': [/(export const VERSION = ')([^']+)(')/g],
  'server.json': [json, /(ghcr\.io\/mythikwolf\/agent-hub:)([^"]+)(")/g],
  'gemini-extension.json': [json],
  'desktop/tauri.conf.json': [json],
  'desktop/Cargo.toml': [cargo],
  'desktop/Cargo.lock': [/(name = "agent-hub-desktop"\r?\nversion = ")([^"]+)(")/g],
  'desktop/welcome/index.html': [welcome],
  'mobile/tauri.conf.json': [json],
  'mobile/Cargo.toml': [cargo],
  'mobile/Cargo.lock': [/(name = "agent-hub-mobile"\r?\nversion = ")([^"]+)(")/g],
  'mobile/welcome/index.html': [welcome],
};

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function versionPlan(next, base = root) {
  const current = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version;
  if (!semver.test(current)) throw Error('Expected a stable package version.');
  if (next !== undefined) {
    if (!semver.test(next)) throw Error('Use a stable major.minor.patch version.');
    const parts = next.split('.').map(Number);
    const before = current.split('.').map(Number);
    const delta = parts.map((n, i) => n - before[i]).find(n => n !== 0);
    if (!(delta > 0) || parts.some(n => n > 65535)) throw Error('Use a newer version with components from 0 to 65535.');
  }
  const files = [];
  for (const [file, fields] of Object.entries(manifests)) {
    const name = path.join(base, file);
    const original = fs.readFileSync(name, 'utf8');
    let updated = original;
    for (const expr of fields) {
      const matches = [...updated.matchAll(expr)];
      if (matches.length !== 1 || matches[0][2] !== current) {
        throw Error(`${file} must contain one matching version field for ${current}.`);
      }
      if (next) updated = updated.replace(expr, (_, start, _value, end) => start + next + end);
    }
    files.push({ name, original, updated });
  }
  return { current, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [next, mode, ...rest] = process.argv.slice(2);
    if ((mode && mode !== '--write') || rest.length) throw Error('Usage: npm run studio:version -- [X.Y.Z [--write]]');
    const { current, files } = versionPlan(next);
    console.log(`Studio ${current} · ${files.length} files agree.`);
    if (next && mode !== '--write') console.log(`Preview studio-v${next}. Add --write to apply.`);
    if (mode === '--write') {
      const changed = [];
      try {
        for (const file of files) {
          changed.push(file);
          fs.writeFileSync(file.name, file.updated);
        }
        versionPlan();
      } catch (err) {
        for (const file of changed) fs.writeFileSync(file.name, file.original);
        throw err;
      }
      console.log(`Prepared studio-v${next}. Update CHANGELOG.md, test, commit and tag the verified build.`);
    }
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
