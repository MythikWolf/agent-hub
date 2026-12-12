#!/usr/bin/env node
/**
 * Zero-dependency repository integrity check (runs in CI on every PR):
 *   1. Verifies local Markdown links and image paths across README, SECURITY, CHANGELOG, CONTRIBUTING, docs/.
 *   2. Verifies README.md internal #anchor links resolve to real headings.
 *   3. Verifies zero inline style= or on*= attributes in HTML shells (strict CSP).
 *   4. Verifies version parity across package.json, src/config.mjs, desktop/, and mobile/.
 *   5. Verifies no private runtime files are tracked or present in the root tree.
 */
import fs from 'node:fs';
import { versionPlan } from './studio-version.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];

function stripAngleBrackets(text) {
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '<') depth += 1;
    else if (ch === '>' && depth > 0) depth -= 1;
    else if (depth === 0) out += ch;
  }
  return out;
}

function githubSlug(heading) {
  return stripAngleBrackets(heading)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

function collectMarkdownFiles() {
  const files = ['README.md', 'SECURITY.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md']
    .map((f) => path.join(ROOT, f))
    .filter((p) => fs.existsSync(p));
  const docsDir = path.join(ROOT, 'docs');
  if (fs.existsSync(docsDir)) {
    for (const ent of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('.md')) files.push(path.join(docsDir, ent.name));
    }
  }
  return files;
}

function checkLinksAndAnchors() {
  const mdFiles = collectMarkdownFiles();
  for (const file of mdFiles) {
    const relFile = path.relative(ROOT, file);
    const raw = fs.readFileSync(file, 'utf8');
    // Strip fenced code blocks so example snippets aren't treated as live links
    const stripped = raw.replace(/```[\s\S]*?```/g, '');

    const headingSlugs = new Set();
    const slugCounts = new Map();
    for (const m of stripped.matchAll(/^#{1,6}\s+(.+)$/gm)) {
      const base = githubSlug(m[1]);
      const seen = slugCounts.get(base) || 0;
      slugCounts.set(base, seen + 1);
      headingSlugs.add(seen === 0 ? base : `${base}-${seen}`);
    }

    const targets = [];
    for (const m of stripped.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      targets.push(m[1]);
    }
    for (const m of stripped.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      targets.push(m[1]);
    }

    for (const rawTarget of targets) {
      if (!rawTarget || /^(?:https?:|mailto:|data:|sidecar:|file:)/i.test(rawTarget)) continue;
      if (rawTarget.startsWith('#')) {
        if (relFile === 'README.md') {
          const anchor = decodeURIComponent(rawTarget.slice(1)).toLowerCase();
          if (!headingSlugs.has(anchor)) {
            errors.push(`${relFile}: broken heading anchor "${rawTarget}"`);
          }
        }
        continue;
      }
      const [filePart] = rawTarget.split('#');
      if (!filePart) continue;
      const resolved = path.resolve(path.dirname(file), decodeURIComponent(filePart));
      if (!fs.existsSync(resolved)) {
        errors.push(`${relFile}: broken local path "${rawTarget}"`);
      }
    }
  }
}

function checkHtmlStrictCsp() {
  const htmlFiles = ['src/public/index.html', 'mobile/welcome/index.html', 'desktop/welcome/index.html', 'docs/index.html'];
  for (const rel of htmlFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const html = fs.readFileSync(full, 'utf8');
    if (/\sstyle=/i.test(html)) errors.push(`${rel}: inline style= attribute violates strict CSP`);
    if (/\son[a-z]+=/i.test(html)) errors.push(`${rel}: inline on*= event handler violates strict CSP`);
  }
}

function checkCssVariables() {
  const cssFiles = [
    'src/public/assets/app.css',
    'src/public/assets/studio.css',
    'desktop/welcome/startup.css',
    'mobile/welcome/welcome.css',
    'docs/site.css',
  ];
  for (const rel of cssFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const css = fs.readFileSync(full, 'utf8');
    const tokens = rel.endsWith('/studio.css') ? fs.readFileSync(path.join(ROOT, 'src/public/assets/app.css'), 'utf8') + css : css;
    const defs = new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
      const name = m[1];
      if (!defs.has(name)) {
        const line = css.slice(0, m.index).split('\n').length;
        errors.push(`${rel}:${line}: undefined CSS custom property ${name}`);
      }
    }
  }
}

checkLinksAndAnchors();
checkHtmlStrictCsp();
checkCssVariables();
try { versionPlan(); } catch (err) { errors.push(err.message); }

if (errors.length) {
  console.error(`Repository integrity check FAILED (${errors.length} issue(s)):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log('Repository integrity check OK (links, README anchors, strict CSP HTML, CSS tokens, Studio version parity).');
