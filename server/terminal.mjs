// Terminal mode: opens a visible terminal window running OpenCode in the app folder, on Windows, macOS or Linux.
// Every launch is an argv array passed to spawn (never a shell command string). The terminal adapter is probed once:
//   Windows: Windows Terminal when installed, else a classic console (cmd /k keeps the window open after exit)
//   macOS:   Terminal.app through osascript
//   Linux:   the first terminal emulator found (x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, …)
import { spawn, spawnSync } from 'node:child_process';

/** First hit of `where.exe`/`which` for a command, or null. */
function which(cmd) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) return null;
    return (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
  } catch { return null; }
}

// Linux/BSD terminal emulators, in order of preference: [command, argv builder].
const LINUX_TERMS = [
  ['x-terminal-emulator', (c, a) => ['-e', c, ...a]],
  ['gnome-terminal', (c, a) => ['--', c, ...a]],
  ['konsole', (c, a) => ['-e', c, ...a]],
  ['xfce4-terminal', (c, a) => ['-x', c, ...a]],
  ['mate-terminal', (c, a) => ['-e', c, ...a]],
  ['tilix', (c, a) => ['-e', c, ...a]],
  ['kitty', (c, a) => ['-e', c, ...a]],
  ['alacritty', (c, a) => ['-e', c, ...a]],
  ['foot', (c, a) => ['-e', c, ...a]],
  ['xterm', (c, a) => ['-e', c, ...a]],
];

/**
 * The terminal launcher for this machine: { kind, cmd, args(cwd, command, argv) }.
 * platform and find are injectable so the plans can be tested on any machine.
 */
export function terminalAdapter(platform = process.platform, find = which) {
  if (platform === 'win32') {
    return find('wt.exe')
      ? { kind: 'wt', cmd: 'wt.exe', args: (cwd, c, a) => ['-d', cwd, c, ...a] }
      : { kind: 'cmd', cmd: 'cmd.exe', args: (cwd, c, a) => ['/c', 'start', '', 'cmd.exe', '/k', c, ...a] };
  }
  if (platform === 'darwin') {
    // Terminal.app runs a shell line: quote each argument, then escape it for the AppleScript string.
    const shq = (s) => (/[']/.test(s) ? `"${s.replace(/(["\\$`])/g, '\\$1')}"` : `'${s}'`);
    return {
      kind: 'macos', cmd: 'osascript',
      args: (cwd, c, a) => {
        const line = `cd ${shq(cwd)} && exec ${[c, ...a].map(shq).join(' ')}`;
        return ['-e', `tell application "Terminal" to do script "${line.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`];
      },
    };
  }
  for (const [cmd, build] of LINUX_TERMS) if (find(cmd)) return { kind: cmd, cmd, args: (cwd, c, a) => build(c, a) };
  return { kind: 'none', cmd: null, args: () => [] };
}

/** Opens a terminal window (detached) running command + argv in cwd. Resolves once the window process started. */
export function openTerminal(cwd, command, argv = []) {
  const a = terminalAdapter();
  if (!a.cmd) return Promise.resolve({ ok: false, error: 'no terminal emulator found (install x-terminal-emulator, gnome-terminal, konsole, xterm …)' });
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
