// T6 (P2 template pack): packs/http.mjs REST against a RUNNING server with a temporary WHYNOTFREE_HOME (never touches the real ~/.whynotfree).
//   PORT=4480 WHYNOTFREE_HOME=<temp dir> node server/server.mjs      then      node packs/test/t6-http.mjs 4480
// Checks: foreign Origin → 403 for inspect/install/export/delete; inspect writes nothing into packs/; install needs the exact fileSha256 that was inspected;
//       duplicate install → 409; pack named <img onerror> rejected and returned text is data only; webp image + nosniff;
//       /api/templates lists pack templates with a source label; export the "Mine" pack then read it back; reserved author → 400; remove → 404 afterwards.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { check, info, done, ROOT } from './helpers.mjs';
import { readPack } from '../pack.mjs';

const PORT = Number(process.argv[2]) || 4480;
const HOST = `127.0.0.1:${PORT}`;
const SELF = `http://${HOST}`;
const PACK = path.join(ROOT, '_final', '14-goi-mau', 'thu.goi-thu-1.0.0.lumpack');

function req({ method = 'GET', p, headers = {}, body }) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { Host: HOST, ...headers } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => { const b = Buffer.concat(c); let j = null; try { j = JSON.parse(b.toString('utf8')); } catch { /* not JSON */ } resolve({ code: res.statusCode, headers: res.headers, buf: b, json: j }); });
    });
    r.on('error', (e) => resolve({ code: -1, json: { error: e.message }, headers: {}, buf: Buffer.alloc(0) }));
    r.end(body);
  });
}
function multipart(buf, name = 'pack.lumpack') {
  const b = 'LumT6Boundary';
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]);
  return { body, headers: { 'Content-Type': `multipart/form-data; boundary=${b}`, 'Content-Length': String(body.length) } };
}
const inspect = (buf, origin = SELF) => { const m = multipart(buf); return req({ method: 'POST', p: '/api/packs/inspect', headers: { ...m.headers, Origin: origin }, body: m.body }); };
const json = (method, p, obj, origin = SELF) => { const body = Buffer.from(JSON.stringify(obj)); return req({ method, p, headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), Origin: origin }, body }); };

const list0 = await req({ p: '/api/packs' });
if (list0.code !== 200) { console.log(`Could not reach ${SELF}/api/packs (${list0.code}). Start the server with a temporary WHYNOTFREE_HOME first.`); process.exit(2); }
if (list0.json.packs.some((x) => x.id === 'thu.goi-thu')) { console.log('The pack thu.goi-thu is installed on this server: remove it first and run again.'); process.exit(2); }
const buf = fs.readFileSync(PACK);

// ---- foreign Origin ----
for (const [what, r] of [
  ['inspect', await inspect(buf, 'https://evil.example')],
  ['install', await json('POST', '/api/packs/install', { fileSha256: 'a'.repeat(64) }, 'https://evil.example')],
  ['export', await json('POST', '/api/packs/export', { id: 'a.b' }, 'https://evil.example')],
  ['remove pack', await req({ method: 'DELETE', p: '/api/packs/thu.goi-thu', headers: { Origin: 'null' } })],
  ['create job', await json('POST', '/api/jobs', { templateId: '009', content: 'hello everyone' }, 'https://evil.example')],
]) check(r.code === 403, `foreign Origin → ${what}: 403`, `${r.code}`);

// ---- inspect: writes nothing, returns data ----
const before = (await req({ p: '/api/packs' })).json.packs.length;
const ins = await inspect(buf);
check(ins.code === 200 && ins.json.ok && ins.json.canInstall, 'inspect test pack: 200, passes checks, installable', `${ins.code} ${ins.json?.errors?.[0] || ''}`);
check((await req({ p: '/api/packs' })).json.packs.length === before, 'inspect installs nothing');
check(ins.json.items.every((x) => typeof x.text === 'string' && x.text.length > 100), 'inspect returns the full text of each item for reading');
const pv = ins.json.items.find((x) => x.thumb);
if (pv) {
  const im = await req({ p: pv.thumb });
  check(im.code === 200 && im.headers['content-type'] === 'image/webp' && im.headers['x-content-type-options'] === 'nosniff', 'preview image: image/webp + nosniff');
}

// ---- install ----
check((await json('POST', '/api/packs/install', { fileSha256: 'b'.repeat(64) })).code === 410, 'install with an uninspected sha → 410');
const noCt = await req({ method: 'POST', p: '/api/packs/install', headers: { 'Content-Type': 'text/plain', Origin: SELF }, body: JSON.stringify({ fileSha256: ins.json.fileSha256 }) });
check(noCt.code === 415, 'install without application/json → 415', `${noCt.code}`);
const inst = await json('POST', '/api/packs/install', { fileSha256: ins.json.fileSha256 });
check(inst.code === 201 && inst.json.id === 'thu.goi-thu', 'install the inspected file → 201', `${inst.code} ${inst.json?.error || ''}`);
const again = await inspect(buf);
check(again.json.install.state === 'installed' && !again.json.canInstall, 're-inspect an installed pack: state installed, cannot install again');
check((await json('POST', '/api/packs/install', { fileSha256: again.json.fileSha256 })).code === 409, 'install the same version again → 409');

// ---- source labels in the template + style lists ----
const tpls = (await req({ p: '/api/templates' })).json;
const mine = tpls.find((x) => x.id === 'thu.goi-thu/mau-045');
check(!!mine && mine.source === 'pack' && mine.restricted === true && /^\/pack-thumbs\/thu\.goi-thu\/template-mau-045\.webp$/.test(mine.thumb), '/api/templates lists the pack template: source pack, restricted, /pack-thumbs/… image');
check(tpls.filter((x) => x.source === 'builtin').length >= 143, '/api/templates still has all built-in templates (source builtin)');
const th = await req({ p: mine.thumb });
check(th.code === 200 && th.headers['content-type'] === 'image/webp', 'pack template image is served (image/webp)');
check((await req({ p: '/pack-thumbs/thu.goi-thu/template-..%2F..%2Fx.webp' })).code === 404, 'pack image: odd path → 404');
const eo = (await req({ p: '/api/edit-options' })).json;
const st = eo?.styles?.find((x) => x.id === 'thu.goi-thu/sach-gon');
check(!!st && st.source === 'pack', '/api/edit-options lists the pack style, source pack', st ? st.thumb : 'not found');

// ---- pack with HTML in its name: rejected, text is data only ----
const j = JSON.parse(buf.toString('utf8'));
const evil = Buffer.from(JSON.stringify({ ...j, id: 'xss.ten-goi', name: '<img src=x onerror=alert(1)>', author: { name: '<script>alert(2)</script>' } }));
const ev = await inspect(evil);
check(ev.code === 200 && !ev.json.ok && ev.json.code === 'rejected' && !ev.json.canInstall, 'pack named <img onerror>: rejected, not installable');
check(ev.json.pack?.name === '<img src=x onerror=alert(1)>', 'the name comes back as plain text (the UI puts it in textContent)');
check((await json('POST', '/api/packs/install', { fileSha256: ev.json.fileSha256 })).code === 422, 'trying to install a rejected pack → 422');
const notPack = await inspect(Buffer.from('hello, not JSON'));
check(notPack.json?.code === 'not-pack', 'file is not a pack → code not-pack', `${notPack.code} ${notPack.json?.code}`);

// ---- export ----
const exRes = await json('POST', '/api/packs/export', { id: 'local.thu', name: 'x', author: 'y', items: ['template:thu.goi-thu/mau-045'] });
check(exRes.code === 400, 'export with the reserved author "local" → 400');
const ex = await json('POST', '/api/packs/export', { id: 'nguoi-thu.goi-xuat', name: 'Test export pack', author: 'Tester', license: 'CC-BY-4.0', version: '1.0.0', items: ['template:thu.goi-thu/mau-045', 'style:thu.goi-thu/sach-gon'] });
const back = ex.code === 200 ? readPack(ex.buf) : null;
check(ex.code === 200 && /attachment; filename="nguoi-thu\.goi-xuat-1\.0\.0\.lumpack"/.test(ex.headers['content-disposition'] || '') && back && !back.report.errors.length && back.items.length === 2,
  'export → the .lumpack file reads back, 2 items, 0 errors', `${ex.code} ${back?.report.errors[0] || ''}`);

// ---- remove ----
check((await req({ method: 'DELETE', p: '/api/packs/thu.goi-thu/items/template/mau-045', headers: { Origin: SELF } })).code === 400, 'delete 1 item of a community pack → 400 (only whole packs can be removed)');
const rm = await req({ method: 'DELETE', p: '/api/packs/thu.goi-thu', headers: { Origin: SELF } });
check(rm.code === 200, 'remove pack → 200');
check(!(await req({ p: '/api/templates' })).json.some((x) => x.id === 'thu.goi-thu/mau-045'), 'after removal: the pack template is gone from /api/templates');
check((await req({ method: 'DELETE', p: '/api/packs/thu.goi-thu', headers: { Origin: SELF } })).code === 404, 'remove again → 404');
info(`server ${SELF}`);
done('T6');
