// Terminal mode: opens a visible terminal window running OpenCode in the app folder.
// Every launch is an argv array passed to spawn (never a shell command string), and the terminal
// adapter is probed once: Windows Terminal when installed, else a classic console; Terminal.app on
// macOS; the system terminal on Linux.
import { spawn, spawnSync } from 'node:child_process';

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';

let cached = null;
/** The terminal launcher for this machine: { kind, cmd, args(cwd, command, argv) }. */
export function terminalAdapter() {
  if (cached) return cached;
  if (WIN) {
    const wt = spawnSync('where.exe', ['wt.exe'], { encoding: 'utf8', windowsHide: true });
    cached = wt.status === 0
      ? { kind: 'wt', cmd: 'wt.exe', args: (cwd, command, argv) => ['-d', cwd, command, ...argv] }
      : { kind: 'cmd', cmd: 'cmd.exe', args: (cwd, command, argv) => ['/c', 'start', '', 'cmd.exe', '/k', command, ...argv] };
  } else if (MAC) {
    cached = {
      kind: 'macos', cmd: 'osascript',
      args: (cwd, command, argv) => ['-e', `tell application "Terminal" to do script "cd ${JSON.stringify(cwd)} && exec ${[command, ...argv].map((a) => JSON.stringify(a)).join(' ')}"`],
    };
  } else {
    cached = { kind: 'linux', cmd: 'x-terminal-emulator', args: (cwd, command, argv) => ['-e', command, ...argv] };
  }
  return cached;
}

/** Opens a terminal window (detached) running command + argv in cwd. Resolves once the window process started. */
export function openTerminal(cwd, command, argv = []) {
  const a = terminalAdapter();
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(a.cmd, a.args(cwd, command, argv), { cwd, detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      return resolve({ ok: false, error: e.message });
    }
    let done = false;
    p.once('error', (e) => { if (!done) { done = true; resolve({ ok: false, error: e.message }); } });
    p.once('spawn', () => { if (!done) { done = true; p.unref(); resolve({ ok: true, terminal: a.kind }); } });
  });
}
