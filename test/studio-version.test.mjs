import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { versionPlan } from '../scripts/studio-version.mjs';

test('Studio release preview is read-only and the version command bumps only app manifests in lockstep', t => {
  const source = fileURLToPath(new URL('../', import.meta.url));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-version-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const plan = versionPlan();
  const next = plan.current.replace(/\d+$/, patch => String(Number(patch) + 1));
  for (const file of plan.files) {
    const target = path.join(base, path.relative(source, file.name));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file.name, target);
  }
  const cli = path.join(base, 'scripts', 'studio-version.mjs');
  fs.mkdirSync(path.dirname(cli));
  fs.copyFileSync(path.join(source, 'scripts', 'studio-version.mjs'), cli);
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
    cwd: base, encoding: 'utf8', windowsHide: true,
  });
  assert.match(run(next), /Preview/);
  assert.equal(versionPlan(undefined, base).current, plan.current);
  assert.match(run(next, '--write'), /Prepared/);
  const updated = versionPlan(undefined, base);
  assert.equal(updated.current, next);
  assert.equal(updated.files.length, plan.files.length);
  for (const file of updated.files.filter(f => f.name.endsWith('Cargo.lock'))) {
    const original = plan.files.find(f => path.relative(source, f.name) === path.relative(base, file.name));
    const before = original.original.split('\n');
    const after = file.original.split('\n');
    assert.equal(before.length, after.length);
    assert.deepEqual(after.filter((line, i) => line !== before[i]).map(line => line.trim()), ['version = "' + next + '"']);
  }
  for (const invalid of [plan.current, next, '5.0.0-beta', '01.2.3', '99999.0.0', 'latest']) {
    assert.throws(() => versionPlan(invalid, base));
  }
  fs.writeFileSync(path.join(base, 'server.json'), '{}');
  assert.throws(() => versionPlan(undefined, base), /server.json/);
  assert.equal(versionPlan().current, plan.current);
});
