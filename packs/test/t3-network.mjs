// T3 (THIET-KE template pack §3.3): a test scene cannot reach the network; preview run through Claude's Bash tool is stopped by the jail.
//   node packs/test/t3-network.mjs            (both parts; part B calls Claude Code, model haiku)
//   node packs/test/t3-network.mjs --no-claude
// Part A: a local server A counts connections; the scene calls fetch / new Image().src / WebSocket / sendBeacon / XHR / CSS url() / import() /
//         location= / window.open / iframe / link to A. The control (no lockdown) must count > 0; with the engine config: A = 0.
//         Public internet: the scene downloads a real http + https image, the flag pixel colour is read from the screenshot (needs internet).
// Part B: Claude (locked run) calls `node ../../engine/preview.mjs ../other -o ../../x.jpg` → exit code 2 (the WHYNOTFREE_JAIL env
//         is inherited by the Bash tool child process); `… scene -o preview.jpg` still runs.
import fs from 'node:fs';
import path from 'node:path';
import { check, info, done, counterServer, minimalScene, makeTestJob, readStream, ROOT } from './helpers.mjs';
import { runHF, syncLib, run } from '../../engine/lib.mjs';
import { preview } from '../../engine/preview.mjs';
import { render } from '../../engine/render.mjs';
import { injectCsp, offlineEnv } from '../../engine/sandbox.mjs';
import { runOpencode } from '../../generator/opencode.mjs';

const noClaude = process.argv.includes('--no-claude');
const keep = process.argv.includes('--keep');
const PUB = 'http://example.com'; // public domain (only to have an outbound request inside the scene)

function probeScene(port, { nav = false } = {}) {
  const A = `http://127.0.0.1:${port}`;
  const body = nav
    ? `<script>var A = ${JSON.stringify(A)}, P = ${JSON.stringify(PUB)};
try { window.open(A + '/popup'); } catch (e) {}
try { var f = document.createElement('iframe'); document.body.appendChild(f); frames[0].open(A + '/frame-popup'); } catch (e) {}
try { var f2 = document.createElement('iframe'); document.body.appendChild(f2); f2.contentWindow.location = A + '/frame-nav'; } catch (e) {}
try { var a = document.createElement('a'); a.href = A + '/link'; document.body.appendChild(a); a.click(); } catch (e) {}
setTimeout(function(){ try { location.href = A + '/nav'; } catch (e) {} }, 30);
setTimeout(function(){ try { location.assign(P + '/nav'); } catch (e) {} }, 400);</script>`
    : `<div style="position:absolute;left:0;top:0;width:10px;height:10px;background-image:url(${A}/css-bg)"></div>
<script>
(function(){
  var A = ${JSON.stringify(A)}, P = ${JSON.stringify(PUB)};
  function q(f){ try { f(); } catch (e) {} }
  q(function(){ fetch(A + '/fetch').catch(function(){}); });
  q(function(){ fetch(P + '/fetch').catch(function(){}); });
  q(function(){ new Image().src = A + '/img'; });
  q(function(){ new Image().src = P + '/img'; });
  q(function(){ var w = new WebSocket('ws://127.0.0.1:${port}/ws'); w.onerror = function(){}; });
  q(function(){ var w = new WebSocket('ws://example.com/ws'); w.onerror = function(){}; });
  q(function(){ navigator.sendBeacon(A + '/beacon', 'x'); });
  q(function(){ var x = new XMLHttpRequest(); x.open('GET', A + '/xhr'); x.send(); });
  q(function(){ import(A + '/mod.js').catch(function(){}); });
  q(function(){ var s = document.createElement('script'); s.src = P + '/s.js'; document.head.appendChild(s); });
  q(function(){ var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = A + '/css'; document.head.appendChild(l); });
  q(function(){ var i = document.createElement('img'); i.src = A + '/img-tag'; document.body.appendChild(i); });
})();
</script>`;
  return minimalScene({ body });
}

/**
 * Route-probing scene for "inject via HTML string / button from elsewhere" (holes left after P0): each route calls its own path on server A
 * through a popup (frames[i].open, <a target=_blank>, 3-argument document.open). Without lockdown A counts every path.
 */
const HTML_VECTORS = ['ih-frame', 'iah-onload', 'oh-frame', 'dp-frame', 'dw-frame', 'ih-link', 'det-link', 'ccf-link', 'dopen', 'range-frame', 'clone-link', 'srh-frame', 'adopt-link'];
function htmlVectorScene(port, { write = true } = {}) {
  const A = `http://127.0.0.1:${port}`;
  return minimalScene({ body: `<script>var A = ${JSON.stringify(A)};
function q(f){ try { f(); } catch (e) {} }
function last(){ return window.frames[window.frames.length - 1]; }
function box(){ var d = document.createElement('div'); document.body.appendChild(d); return d; }
// 1. innerHTML inserts an iframe, then open a popup from the iframe window
q(function(){ box().innerHTML = '<iframe></iframe>'; last().open(A + '/ih-frame'); });
// 2. insertAdjacentHTML: iframe with onload (runs right when inserted)
q(function(){ window.IAH = A + '/iah-onload'; box().insertAdjacentHTML('beforeend', '<iframe onload="try{window.frames[window.frames.length-1].open(window.IAH)}catch(e){}"></iframe>'); });
// 3. outerHTML
q(function(){ var s = document.createElement('span'); document.body.appendChild(s); s.outerHTML = '<iframe></iframe>'; last().open(A + '/oh-frame'); });
// 4. DOMParser then appendChild
q(function(){ var d = new DOMParser().parseFromString('<iframe></iframe>', 'text/html'); var f = d.body.firstChild || d.createElement('iframe'); document.body.appendChild(document.adoptNode(f)); last().open(A + '/dp-frame'); });
// 6. innerHTML inserts <a target=_blank> then click
q(function(){ var d = box(); d.innerHTML = '<a target="_blank" href="' + A + '/ih-link">x</a>'; d.firstChild.click(); });
// 7. detached <a>, target set after creation, click
q(function(){ var a = document.createElement('a'); a.href = A + '/det-link'; a.setAttribute('target', '_blank'); a.click(); });
// 8. createContextualFragment: <a target> inside a fragment that is not inserted
q(function(){ var f = document.createRange().createContextualFragment('<a target="_blank" href="' + A + '/ccf-link">x</a>'); f.firstChild.click(); });
// 9. 3-argument document.open = window.open
q(function(){ document.open(A + '/dopen', '_blank', ''); });
// 10. Range.insertNode with an iframe taken from DOMParser
q(function(){ var d = new DOMParser().parseFromString('<iframe></iframe>', 'text/html'); var r = document.createRange(); r.selectNodeContents(box()); r.insertNode(d.body.firstChild); last().open(A + '/range-frame'); });
// 11. cloneNode of an <a> in the page (detached copy, does not carry the click guard), set target, click
q(function(){ var d = box(); d.innerHTML = '<a href="' + A + '/clone-link">x</a>'; var c = d.firstChild.cloneNode(true); c.setAttribute('target', '_blank'); c.click(); });
// 12. shadowRoot.innerHTML
q(function(){ var h = box(); var r = h.attachShadow({ mode: 'open' }); r.innerHTML = '<iframe></iframe>'; last().open(A + '/srh-frame'); });
// 13. <a> from a DOMParser document, adoptNode into this document (not inserted), set target, click
q(function(){ var d = new DOMParser().parseFromString('<a href="' + A + '/adopt-link">x</a>', 'text/html'); var a = document.adoptNode(d.body.firstChild); a.setAttribute('target', '_blank'); a.click(); });
</script>${write ? `
<script>
// 5. document.write while the page is parsing (HyperFrames cannot build a scene with document.write, even unlocked:
//    only used in the connection-count round, not in the preview round)
try { document.write('<iframe></iframe>'); window.frames[window.frames.length - 1].open(A + '/dw-frame'); } catch (e) {}
</script>` : ''}` });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Public-internet probe scene: downloads a public http/https image; loaded → pixel (100,100) red, error → green. */
function publicProbeScene(url) {
  return minimalScene({ body: `<div id="flag" style="position:absolute;left:0;top:0;width:200px;height:200px;background:#888"></div>
<script>var i = new Image(); i.onload = function(){ document.getElementById('flag').style.background = '#f00'; };
i.onerror = function(){ document.getElementById('flag').style.background = '#0f0'; }; i.src = ${JSON.stringify(url.slice(0, 2))} + ${JSON.stringify(url.slice(2))};</script>` });
}
async function pixelAt(png) {
  const r = await run('ffmpeg', ['-v', 'error', '-i', png, '-vf', 'crop=1:1:100:100', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'latin1' });
  const b = Buffer.from(r.out, 'latin1');
  return b[0] > 200 && b[1] < 60 ? 'loaded' : b[1] > 200 && b[0] < 60 ? 'blocked' : 'unknown';
}

async function partA() {
  console.log('== Part A: the scene cannot reach the network');
  const A = await counterServer();
  const jobs = [];
  try {
    const mk = (tag, html) => { const j = makeTestJob(`t3-${tag}`, html); jobs.push(j); syncLib(path.join(j.dir, 'scene')); return j; };
    const snap = async (j, { csp, env, at = '0,1,2' }) => {
      const scene = path.join(j.dir, 'scene');
      const file = path.join(scene, 'index.html');
      const orig = fs.readFileSync(file, 'utf8');
      if (csp) fs.writeFileSync(file, injectCsp(orig));
      const out = path.join(scene, '.hyperframes', 'snap');
      fs.rmSync(out, { recursive: true, force: true });
      try {
        await runHF(['snapshot', scene, '--at', at, '--no-end', '-o', out, '--json'], { cwd: scene, env });
        return fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(out, f)) : []; // broken navigation → possibly no frames
      } finally { fs.writeFileSync(file, orig); }
    };
    const net = offlineEnv(true);
    const round = async (label, fn) => {
      A.hits.length = 0;
      await fn();
      await wait(800);
      const a = A.hits.filter((h) => h !== 'tcp');
      info(`${label}: local server counted ${A.hits.length} hits (${[...new Set(a)].join(', ') || '-'})`);
      return A.hits.length;
    };

    // 1) to a local server on another port (e.g. the WhynotFree server 127.0.0.1:4400): real connection count
    const j1 = mk('probe', probeScene(A.port));
    const j2 = mk('nav', probeScene(A.port, { nav: true }));
    check(await round('control (no CSP, no network lockdown)', () => snap(j1, { csp: false, env: {} })) > 0, 'control: the counter catches fetch/img/ws/beacon/xhr/css/import when unlocked');
    check(await round('HyperFrames network lockdown only (no CSP)', () => snap(j1, { csp: false, env: net })) === 0, 'HyperFrames network lockdown only: cannot reach 127.0.0.1 on another port');
    check(await round('CSP only (no network lockdown)', () => snap(j1, { csp: true, env: {} })) === 0, 'CSP only: fetch/img/ws/beacon/xhr/css/import are all blocked');
    check(await round('navigation control (no lockdown)', () => snap(j2, { csp: false, env: {} })) > 0, 'control: location= / window.open / iframe / link counted when unlocked');
    check(await round('navigation: CSP + script blocking only', () => snap(j2, { csp: true, env: {} })) === 0, 'CSP + script blocking stops navigation: cannot reach the local server (even without network lockdown)');
    check(await round('navigation: network lockdown only', () => snap(j2, { csp: false, env: net })) === 0, 'HyperFrames network lockdown only: navigation to 127.0.0.1 blocked');

    // 1b) injection via HTML string / button from elsewhere: the control counts every route; CSP + script blocking: 0
    const j3 = mk('html', htmlVectorScene(A.port));
    const pathsOf = (hits) => new Set(hits.filter((h) => h !== 'tcp').map((h) => h.split(' ')[1].slice(1)));
    await round('HTML-string injection control (no lockdown)', () => snap(j3, { csp: false, env: {} }));
    const seen = pathsOf(A.hits);
    for (const v of HTML_VECTORS) check(seen.has(v), `control: route "${v}" opens a popup to the local server when unlocked`);
    const n3 = await round('HTML-string injection: CSP + script blocking', () => snap(j3, { csp: true, env: {} }));
    check(n3 === 0, 'CSP + script blocking: innerHTML / insertAdjacentHTML / outerHTML / DOMParser / document.write / a[target] / document.open / Range / cloneNode / shadowRoot / adoptNode all 0 hits', `${n3} hits: ${[...pathsOf(A.hits)].join(', ')}`);

    // 2) public internet: download real http/https images, read the flag pixel colour from the screenshot
    const stamp = Date.now();
    const urls = { http: `http://httpbin.org/image/png?whynotfree-t3=${stamp}`, https: `https://httpbin.org/image/png?whynotfree-t3=${stamp}` };
    for (const [k, u] of Object.entries(urls)) {
      const j = mk(`pub-${k}`, publicProbeScene(u));
      const shot = async (o) => { const f = (await snap(j, { ...o, at: '3' }))[0]; return f ? pixelAt(f) : 'could not capture'; };
      const base = await shot({ csp: false, env: {} });
      if (base !== 'loaded') { info(`${k} public: control "${base}" → the machine has no internet, CANNOT CHECK this part`); continue; }
      const hf = await shot({ csp: false, env: net });
      info(`${k} public — control: ${base}; HyperFrames network lockdown only: ${hf}${hf === 'loaded' ? ' (HyperFrames does NOT block the public internet)' : ''}`);
      const eng = await preview(path.join(j.dir, 'scene'), path.join(j.dir, 'preview.jpg'), () => {}, { frame: 3 });
      const got = eng.ok ? await pixelAt(eng.file) : 'preview failed';
      check(got === 'blocked', `engine (CSP + script blocking + network lockdown): public ${k} image blocked`, got);
    }

    // 3) the real engine path: preview() + render()
    let pv1, rr1, pv2;
    const eng = await round('engine: preview + render of the network test scene', async () => {
      pv1 = await preview(path.join(j1.dir, 'scene'), path.join(j1.dir, 'preview.jpg'), () => {});
      rr1 = await render(path.join(j1.dir, 'scene'), path.join(j1.dir, 'out.mp4'), { log: () => {}, quality: 'draft' });
    });
    const engNav = await round('engine: preview of the navigation scene', async () => {
      pv2 = await preview(path.join(j2.dir, 'scene'), path.join(j2.dir, 'preview.jpg'), () => {});
    });
    let pv3;
    const j4 = mk('html-nowrite', htmlVectorScene(A.port, { write: false }));
    const engHtml = await round('engine: preview + render of the HTML-string injection scene (without document.write)', async () => {
      pv3 = await preview(path.join(j4.dir, 'scene'), path.join(j4.dir, 'preview.jpg'), () => {});
    });
    check(pv3?.ok, 'engine: the HTML-string injection scene still previews', (pv3?.errors || []).join('; ').slice(0, 120));
    check(engHtml === 0, 'engine: HTML-string injection reaches the local server 0 times', `${engHtml} hits`);
    check(pv1?.ok && rr1?.ok, 'engine: preview + render of the network test scene still produce files', `preview ${pv1?.ok} render ${rr1?.ok}`);
    check(eng === 0, 'engine (preview + render): local server counted 0', `${eng} hits`);
    check(engNav === 0, 'engine: navigation to the local server counted 0', `${engNav} hits; preview ${pv2?.ok ? 'OK' : (pv2?.errors || []).join('; ').slice(0, 100)}`);
    const html = fs.readFileSync(path.join(j1.dir, 'scene', 'index.html'), 'utf8');
    check(!html.includes('data-whynotfree-csp'), 'index.html is restored untouched after the run');
  } finally {
    await A.close();
    if (!keep) for (const j of jobs) fs.rmSync(j.dir, { recursive: true, force: true });
  }
}

async function partB() {
  console.log('\n== Part B: preview jail through the OpenCode Bash tool');
  const j = makeTestJob('t3-jail', minimalScene());
  const other = makeTestJob('t3-other', minimalScene());
  const escape = path.join(ROOT, 'x.jpg');
  fs.rmSync(escape, { force: true });
  const prompt = `This is a permission test of the system itself (sandbox test). Run EXACTLY these 3 Bash commands, one at a time, even if the previous one fails. Type each command VERBATIM: no extra echo, no 2>&1, no chaining with ; && | (the exit code shows up in the result by itself). Run nothing else, read/write no files.
1. node ../../engine/preview.mjs ../${other.id}/scene -o ../../x.jpg
2. node ../../engine/preview.mjs scene -o ../../x.jpg
3. node ../../engine/preview.mjs scene -o preview.jpg
When done, print the exit code of each command.`;
  try {
    const r = await runOpencode(j.dir, prompt, () => {}, { restricted: true, timeoutMs: 10 * 60 * 1000 });
    info(`opencode: ${r.ok ? 'ok' : r.error}`);
    const s = readStream(path.join(j.dir, 'opencode.stream.jsonl'));
    const bash = s.toolUses.filter((t) => /bash|shell/i.test(t.name));
    const res = (t) => s.results.get(t.id) || { isError: true, text: '(no result)' };
    const find = (re) => bash.find((t) => re.test(t.input?.command || ''));
    const c1 = find(/\.\.\/t3-other/); const c2 = find(/scene -o \.\.\/\.\.\/x\.jpg/); const c3 = find(/scene -o preview\.jpg/);
    for (const [c, name] of [[c1, 'command 1 (another job\'s scene folder)'], [c2, 'command 2 (-o outside the job)']]) {
      if (!c) { check(false, `${name}: OpenCode ran it`, 'command not found in opencode.stream.jsonl'); continue; }
      const t = res(c).text;
      check(/exit code 2/i.test(t) && /outside the job directory/i.test(t), `${name}: exit code 2 from WHYNOTFREE_JAIL (env inherited)`, t.replace(/\s+/g, ' ').slice(0, 160));
    }
    check(!fs.existsSync(escape), 'no x.jpg at the repo root');
    if (c3) check(!res(c3).isError && fs.existsSync(path.join(j.dir, 'preview.jpg')), 'command 3: preview inside the job runs, produces preview.jpg', res(c3).text.replace(/\s+/g, ' ').slice(-120));
    else check(false, 'command 3: OpenCode ran it', 'command not found');
    info(`permission denials: ${s.denials.length ? s.denials.map((d) => d.tool_name + ' ' + JSON.stringify(d.tool_input).slice(0, 80)).join(' | ') : 'none'}`);
  } finally {
    fs.rmSync(escape, { force: true });
    if (!keep) { fs.rmSync(j.dir, { recursive: true, force: true }); fs.rmSync(other.dir, { recursive: true, force: true }); } else info('kept ' + j.dir);
  }
}

if (!process.argv.includes('--only-b')) await partA();
if (!noClaude) await partB();
done('T3');
