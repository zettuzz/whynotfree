# Plan: pluggable CLI harnesses (OpenCode · Claude Code · agy)

Goal: let WhynotFree use any locally installed agent CLI as the "engine" for scene
writing (and script rewrite / story), with model selection that follows the
harness's own configuration - the same way the OpenCode integration works today.

## 1. Current state

- `generator/opencode.mjs` is a de-facto adapter: `findOpencode()`,
  `opencodeCommand()`, `opencodeArgs()`, `runOpencode()` (JSONL stream,
  `.opencode-task.md`, restricted agent config, timeout).
- `generator/jobs.mjs`: `MODES = ['auto','api','opencode','manual']`,
  `resolveMode()` falls back api -> opencode -> manual.
- Model selection: `OPENCODE_MODEL` env > `job.opencodeModel` (added) >
  OpenCode config default. `GET /api/opencode` exposes models + default;
  `POST /api/opencode/default` writes the project `opencode.json`.
- Other consumers of `runOpencode`: `rewrite.mjs`, `story.mjs`,
  `audio-job.mjs`, `edit/llm-text.mjs`.

## 2. Target architecture

```
generator/harness/
  index.mjs        registry: list(), find(id), resolve(preference)
  contract.mjs     adapter shape + shared helpers (spawn, JSONL, timeout)
  opencode.mjs     wraps today's generator/opencode.mjs
  claude-code.mjs  `claude` CLI
  agy.mjs          Antigravity CLI
```

### Adapter contract

```js
export default {
  id: 'claude-code',
  label: 'Claude Code',
  binEnv: 'CLAUDE_BIN',          // env override
  candidates: ['claude'],        // PATH names, then known locations
  models: {
    list(ctx),                   // -> [{ id, provider, label, variants?, default? }]
    readDefault(ctx),            // -> { model, source } | { model: null }
    writeDefault(ctx, model),    // optional; only project-scoped files
  },
  run(ctx, { cwd, prompt, model, timeoutMs, restricted, onEvent }),
  // -> { ok, result, error?, events? }
  capabilities: { modelsList, modelFlag, jsonStream, restricted, session, resume },
};
```

Rules:
- Never guess flags: each adapter's flags are confirmed from `<bin> --help`
  during implementation and pinned in a comment with the tested version.
- `run()` must always strip secrets from the child env (reuse
  `engine/sandbox.mjs` `stripSecrets`), set a timeout, and kill the child.
- Adapters must be pure Node (no shell), argv arrays only - no string
  interpolation of user content.
- Restricted mode: if a harness cannot sandbox, mark `restricted: false` and
  refuse to run untrusted templates (packs) with it.

### Detection

`findHarness(id)`:
1. env override (`OPENCODE_BIN`, `CLAUDE_BIN`, `AGY_BIN`);
2. PATH lookup (`where.exe` / `which`), preferring `.exe` on Windows;
3. known install locations;
4. `<bin> --version` for the version badge, cached per process.

`GET /api/harnesses` returns:
`{ harnesses: [{ id, label, installed, version, defaultModel, models, capabilities }], preferred }`.

## 3. Model sync (same model as today's OpenCode flow)

Three layers exist in every harness (OpenCode documented; verify per harness):

| Layer | Persists? | How WhynotFree uses it |
|---|---|---|
| config default | yes | read to show/reflect; optional "set as default" |
| per run (`--model`) | no | `job.harnessModel` passed to `run()` |
| per session (`/models`) | no | cannot be observed; document this limit in the UI |

`job.harnessModel` is validated against the harness's model list when the list
is available, else against `provider/model[#variant]` syntax (already
implemented in `normalizeOpencodeModel`).

## 4. Server API

```
GET  /api/harnesses                -> detection + models + defaults
GET  /api/harnesses/:id/models     -> refresh one harness (cache 30 s)
POST /api/harnesses/default       { harness, model } -> write project-scoped config
```

`POST` requires the same Origin check as existing write routes; only project
files (`opencode.json`, `.claude/settings*.json`, agy's project config) may be
written - never the user's global config.

## 5. Job flow

- Replace `mode: opencode` with `harness: '<id>'` while keeping `opencode` and
  `claude` as aliases (`normMode` already maps `claude` -> `opencode`; change to
  `claude` -> `claude-code`).
- `resolveMode('auto')`: api -> preferred harness (first installed in the
  saved order) -> manual.
- `job.engine` records the harness id so the job list can show it.
- Fallback on auth/network errors stays per-harness, with `fallbackFrom`
  recorded exactly as today.
- Shared prompt file convention: `.<harness>-task.md` in the job dir; the jail
  config is written per harness (only when the harness supports it).

## 6. UI

- Engine group: "Harness" select (detected ones only) + "Model" select fed by
  that harness, with "Follow default" and "Set as default".
- Show a badge per harness: installed version / not found.
- The existing API provider select stays independent (API vs harness).
- Hint explains that a `/models` switch inside the harness TUI is session-only.

## 7. Phases

**P0 - extract the adapter (no behavior change)**
- Move `opencode.mjs` behind `harness/opencode.mjs`, keep re-exports.
- `GET /api/harnesses` returns only OpenCode, identical data to `/api/opencode`.
- Acceptance: all existing suites pass; `/api/opencode` unchanged.

**P1 - Claude Code adapter**
- Confirm non-interactive flags (`claude -p`, `--output-format json`, `--model`,
  permissions flags) against the installed version.
- Model list: `claude` CLI exposes models? If not, use a static catalog from
  config + allow free-text `provider/model`-style ids.
- Restricted mode: only if permission flags can deny shell/network.
- Acceptance: fake-binary test (like `fakeOpencode` in llm-check) covers args,
  env stripping, timeout, JSON parsing, model pass-through.

**P2 - agy adapter**
- Probe `agy --help`; fill capabilities. agy is the Antigravity CLI used by
  the context-bridge agent; assume no JSON stream until verified.
- Acceptance: same fake-binary test; if no restricted mode, packs stay blocked.

**P3 - unify + polish**
- Preferred-harness ordering in settings; per-harness model memory.
- Job cards show harness + model.
- Doctor panel lists all harnesses with versions and auth hints.
- Docs: `docs/CHI-TIET.md`, `.env.example`, README.

## 8. Test plan

- Unit: adapter arg builders, model validation, config merge/write refusal on
  commented files.
- Integration: spawn the server with `WHYNOTFREE_HOME` in a temp dir and fake
  harness binaries (the pattern already used by `server/test/llm-check.mjs`),
  assert HTTP responses and that no key leaks.
- Regression: run `server/test/llm-check.mjs`, `doctor-check.mjs`,
  `story-check.mjs`, `packs/test/t3-network.mjs`.

## 9. Risks / open questions

- Each CLI changes flags between versions; pin supported ranges and fail with a
  clear "update harness / update WhynotFree" message.
- Model catalogs differ per harness; keep ids namespaced (`harness:model`).
- Session-level model changes cannot be mirrored (documented).
- agy/Claude Code may not support a jail; restricted templates then need
  OpenCode or manual mode.
- Auth: harnesses own their credentials; WhynotFree must never read or copy them
  into job dirs or logs.
