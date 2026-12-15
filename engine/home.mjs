// The app's data folder: ~/.whynotfree (WHYNOTFREE_HOME overrides it).
// A ~/.lumreels folder from before the rename is moved over once, so keys, voices, packs and drafts carry.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function home() {
  const forced = process.env.WHYNOTFREE_HOME;
  if (forced) return path.resolve(forced);
  const next = path.join(os.homedir(), '.whynotfree');
  const old = path.join(os.homedir(), '.lumreels');
  if (!fs.existsSync(next) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, next);
    } catch {
      try { fs.cpSync(old, next, { recursive: true }); } catch { return old; }
    }
  }
  return next;
}
