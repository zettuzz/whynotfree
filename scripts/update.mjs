#!/usr/bin/env node
// Check for a new version on GitHub before starting the app (npm start calls it via "prestart").
//   node scripts/update.mjs          : check, and if there is a new version ask to update (default Yes)
//   node scripts/update.mjs --json   : check only, print JSON (the server uses it to show a notice in the UI)
//   node scripts/update.mjs --yes    : update without asking when there is a new version
// Skip: WHYNOTFREE_SKIP_UPDATE=1. Without network / not a git clone it exits quietly and the app still runs.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (args, timeout = 15000) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout, windowsHide: true });

export function checkUpdate({ fetch = true } = {}) {
  if (!fs.existsSync(path.join(ROOT, '.git'))) return { ok: false, reason: 'Not a git clone (zip download?), cannot check for new versions' };
  if (git(['--version'], 5000).status !== 0) return { ok: false, reason: 'git is not installed' };
  const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 5000);
  if (up.status !== 0) return { ok: false, reason: 'The current branch does not track a branch on GitHub' };
  if (fetch) {
    const f = git(['fetch', '--quiet', '--no-tags'], 20000);
    if (f.status !== 0) return { ok: false, reason: 'Could not connect to GitHub (offline?)' };
  }
  const behind = Number(git(['rev-list', '--count', 'HEAD..@{u}']).stdout.trim()) || 0;
  const ahead = Number(git(['rev-list', '--count', '@{u}..HEAD']).stdout.trim()) || 0;
  const dirty = git(['status', '--porcelain', '--untracked-files=no']).stdout.trim().length > 0;
  const changes = behind ? git(['log', '--format=%s', '-n', '8', 'HEAD..@{u}']).stdout.trim().split(/\r?\n/).filter(Boolean) : [];
  return { ok: true, behind, ahead, dirty, upstream: up.stdout.trim(), changes, checkedAt: new Date().toISOString() };
}

export function applyUpdate(log = console.log) {
  const before = git(['rev-parse', 'HEAD']).stdout.trim();
  const pull = git(['pull', '--ff-only', '--quiet'], 120000);
  if (pull.status !== 0) return { ok: false, error: (pull.stderr || pull.stdout || '').trim().slice(-400) };
  const changed = git(['diff', '--name-only', before, 'HEAD']).stdout.split(/\r?\n/);
  if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) {
    log('Dependencies changed, running npm install…');
    const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', timeout: 15 * 60 * 1000 });
    if (npm.status !== 0) return { ok: false, error: 'npm install failed, run it by hand: npm install' };
  }
  return { ok: true, files: changed.filter(Boolean).length };
}

function ask(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const t = setTimeout(() => { rl.close(); console.log('(no answer after 30 seconds, running the current version)'); resolve(false); }, 30000);
    // the Vietnamese word for "no" is accepted too: users may answer in Vietnamese
    rl.question(q, (a) => { clearTimeout(t); rl.close(); resolve(!/^\s*(n|no)\s*$/i.test(a)); });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--json')) { process.stdout.write(JSON.stringify(checkUpdate())); return; }
  if (process.env.WHYNOTFREE_SKIP_UPDATE === '1') return;
  console.log('WhynotFree: checking GitHub for a new version…');
  const r = checkUpdate();
  if (!r.ok) { console.log(`  Skipping update check: ${r.reason}.`); return; }
  if (!r.behind) { console.log('  Already on the latest version.'); return; }
  console.log(`\n  ★ ${r.behind} new updates:`);
  for (const c of r.changes) console.log('    • ' + c);
  if (r.behind > r.changes.length) console.log(`    • … and ${r.behind - r.changes.length} more changes`);
  if (r.dirty || r.ahead) {
    console.log(`\n  This machine has ${r.dirty ? 'hand-edited files' : ''}${r.dirty && r.ahead ? ' and ' : ''}${r.ahead ? 'own commits not on GitHub' : ''}, so it will not auto-update.`);
    console.log('  Merge by hand: git stash && git pull && git stash pop   (then npm install if needed)\n');
    return;
  }
  const yes = argv.includes('--yes') || process.env.WHYNOTFREE_AUTO_UPDATE === '1' || (process.stdin.isTTY ? await ask('\n  Update now before starting? [Y/n] ') : false);
  if (!yes) { console.log('  Running the current version. Update later with: git pull && npm install\n'); return; }
  const u = applyUpdate();
  if (u.ok) console.log(`  Updated (${u.files} files). Starting the new version…\n`);
  else console.log(`  Update failed: ${u.error}\n  Running the current version. Update by hand: git pull && npm install\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.log('  Skipping update check: ' + e.message); });
}
