// Reads audio from analysis.json (silences + a 10 ms voice-band loudness envelope written by `lumedit analyze`) to place cuts
// where the voice really breaks, not at whisper's word edges (it can be off by 0.2 s and sometimes assigns the wrong spot).
// All timestamps are source seconds.

export const TAIL_Q = 0.12;  // left after the voice stops (into the silence)
export const LEAD_Q = 0.10;  // left before the voice comes back
export const REACH = 0.35;   // no silence: look for the deepest dip within this many seconds around the word edge

/** Audio reader. Without analysis.env (an old analysis) only silences are used, `env` = null. */
export function soundOf(analysis) {
  const quiet = (analysis?.quiet || []).map(([a, b]) => [a, b]);
  const E = analysis?.env && Array.isArray(analysis.env.db) && analysis.env.db.length ? analysis.env : null;
  const hop = E?.hop || 0.01;
  // "voice break" threshold: below the silence threshold + 1/4 of the way up to voice level (at least 4 dB)
  const breakDb = E ? E.threshold + Math.max(4, 0.25 * (E.speech - E.threshold)) : null;
  const at = (t) => (E ? E.db[Math.min(E.db.length - 1, Math.max(0, Math.round(t / hop)))] : null);
  /** 30 ms average around each step in [t0, t1] → [{t, db}]. */
  const smooth = (t0, t1) => {
    if (!E || t1 <= t0) return [];
    const i0 = Math.max(0, Math.round(t0 / hop)); const i1 = Math.min(E.db.length - 1, Math.round(t1 / hop));
    const out = [];
    for (let i = i0; i <= i1; i++) {
      const a = E.db[Math.max(0, i - 1)]; const b = E.db[i]; const c = E.db[Math.min(E.db.length - 1, i + 1)];
      out.push({ t: i * hop, db: (a + b + c) / 3 });
    }
    return out;
  };
  return {
    env: E, quiet, breakDb, at,
    /** Longest silence touching [a, b]: {q0, q1} (the silence's real edges, not clipped to [a, b]) or null. */
    quietTouching(a, b) {
      let best = null;
      for (const [q0, q1] of quiet) {
        const lo = Math.max(q0, a); const hi = Math.min(q1, b);
        if (hi > lo && (!best || hi - lo > best.len)) best = { q0, q1, len: hi - lo };
      }
      return best;
    },
    /** Deepest dip (30 ms) in [t0, t1]; on a tie (≤ 1 dB) take the later spot when late, the earlier otherwise. */
    quietest(t0, t1, late = false) {
      const s = smooth(t0, t1);
      if (!s.length) return (t0 + t1) / 2;
      const min = Math.min(...s.map((x) => x.db));
      const near = s.filter((x) => x.db <= min + 1);
      return (late ? near[near.length - 1] : near[0]).t;
    },
    /** Does the voice break within [t0, t1] (a silence, or a dip below breakDb). No env → true. */
    hasBreak(t0, t1) {
      if (this.quietTouching(t0, t1)) return true;
      if (!E) return true;
      const s = smooth(t0, t1);
      return !s.length || Math.min(...s.map((x) => x.db)) <= breakDb;
    },
  };
}

/**
 * Where the cut starts after the kept word `a` (the dropped/next word starts at `nextS`, ends at `limit`): into the silence after the word
 * if possible; with continuous speech, the deepest dip right after the word (leaning towards keeping more, since whisper often ends words early).
 * Returns null when the audio cannot be read (the old code computes it).
 */
export function cutAfter(snd, a, nextS, limit) {
  const q = snd.quietTouching(a.e - 0.06, Math.max(nextS, a.e) + 0.10);
  if (q) return Math.min(Math.max(q.q0, a.s + 0.02) + TAIL_Q, q.q1);
  if (!snd.env) return null;
  return snd.quietest(a.e - 0.03, Math.max(a.e, Math.min(limit, a.e + REACH)), true);
}

/** Where the cut ends before the kept word `b` (the dropped/previous word ends at `prevE`, starts at `limit`). */
export function cutBefore(snd, b, prevE, limit) {
  const q = snd.quietTouching(Math.min(prevE, b.s) - 0.10, b.s + 0.06);
  if (q) return Math.max(Math.min(q.q1, b.e - 0.02) - LEAD_Q, q.q0);
  if (!snd.env) return null;
  return snd.quietest(Math.min(b.s, Math.max(limit, b.s - REACH)), b.s + 0.03, false);
}
