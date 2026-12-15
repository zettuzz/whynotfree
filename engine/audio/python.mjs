// Which Python interpreter runs the TTS scripts (Kokoro / Piper / VieNeu / edge-tts).
//
// A machine can have several interpreters and the default `python` is not always the one with the TTS modules
// installed (2026-12-15: `python` = 3.15 had no edge-tts while `py -3.13` had a broken Kokoro and no edge-tts,
// so every voiceover failed). So: probe the candidates once, pick the one that can actually speak
// (local engines first, then edge-tts), and cache the choice for the rest of the process.
// WHYNOTFREE_PYTHON always wins when it is set.
import { spawnSync } from 'node:child_process';

// Order matters: the plain `python` on PATH first, then the launcher pins used on this machine.
const CANDIDATES = [
  { cmd: 'python', args: [] },
  { cmd: 'py', args: ['-3.13'] },
  { cmd: 'py', args: ['-3.15'] },
];

// One probe per interpreter: fast module lookup for every TTS package, plus a real `import edge_tts`
// (find_spec can report a package that is present but broken, and edge-tts is the universal fallback).
const PROBE_CODE = [
  'import importlib.util, json, sys',
  'mods = {}',
  'for m in ("vieneu", "kokoro", "piper", "soundfile", "edge_tts"):',
  '    try:',
  '        mods[m] = importlib.util.find_spec(m) is not None',
  '    except Exception:',
  '        mods[m] = False',
  'if mods["edge_tts"]:',
  '    try:',
  '        import edge_tts  # noqa: F401',
  '    except Exception:',
  '        mods["edge_tts"] = False',
  'print(json.dumps({"version": sys.version.split()[0], "exe": sys.executable, "mods": mods}))',
].join('\n');

/** Runs the probe against one interpreter. Returns null when it cannot start or prints nothing usable. */
function probe(cmd, args) {
  let r;
  try {
    r = spawnSync(cmd, [...args, '-c', PROBE_CODE], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  } catch { return null; }
  if (r.error || r.status !== 0 || !r.stdout) return null;
  const line = r.stdout.trim().split(/\r?\n/).pop();
  try {
    const j = JSON.parse(line);
    return { cmd, args, exe: j.exe || cmd, version: j.version || '?', mods: j.mods || {} };
  } catch { return null; }
}

let cached = null;

/**
 * The interpreter used for TTS: `{ cmd, args, exe, version, mods, source }`.
 * source: 'WHYNOTFREE_PYTHON' | 'probe' | 'none' (no candidate answered, falls back to plain `python`).
 */
export function resolvePython({ refresh = false } = {}) {
  if (cached && !refresh) return cached;
  const forced = process.env.WHYNOTFREE_PYTHON;
  if (forced) {
    const p = probe(forced, []);
    cached = { ...(p || { cmd: forced, args: [], exe: forced, version: '?', mods: {} }), source: 'WHYNOTFREE_PYTHON' };
    return cached;
  }
  const found = [];
  let best = null;
  for (const c of CANDIDATES) {
    const p = probe(c.cmd, c.args);
    if (!p) continue;
    found.push(p);
    // The interpreter that can actually speak wins: local engines first (Kokoro, VieNeu, Piper),
    // then edge-tts as a tie-breaker, then the candidate order.
    const score = (p.mods.kokoro && p.mods.soundfile ? 2 : 0) + (p.mods.vieneu ? 1 : 0) + (p.mods.piper ? 1 : 0) + (p.mods.edge_tts ? 0.5 : 0);
    if (!best || score > best.score) best = { ...p, score };
  }
  if (best) {
    const { score: _score, ...p } = best;
    cached = { ...p, source: 'probe' };
  } else if (found.length) cached = { ...found[0], source: 'probe' };
  else cached = { cmd: 'python', args: [], exe: 'python', version: '?', mods: {}, source: 'none' };
  return cached;
}

/** Full command line of an interpreter, e.g. `['py', '-3.13']`. Spread it in front of the script arguments. */
export const pythonCommand = (py = resolvePython()) => [py.cmd, ...py.args];

/** Human-readable name for logs, e.g. `python (Python 3.15.0)`. */
export function pythonLabel(py = resolvePython()) {
  const cmd = pythonCommand(py).join(' ');
  return py.version && py.version !== '?' ? `${cmd} (Python ${py.version})` : cmd;
}
