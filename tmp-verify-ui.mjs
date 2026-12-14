import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA + '/Google/Chrome/Application/chrome.exe',
].find((p) => p && fs.existsSync(p));

const OUT = path.join(process.env.TEMP || '.', 'ui-shots');
fs.mkdirSync(OUT, { recursive: true });

const APP_IDS = ['chars','clearAt','content','duration','durHint','durWarn','formErr','glangHint','glangMiss','go','grid','jobs','mode','modeHint','model','modelHint','multiPick','picked','pickNote','q','ratioHint','ratioSize','readyOnly','rewrite','runAt','rwBox','rwHint','storyBox','tplCount','viewer','vTitle','vVideo','vDesc','vClose'];
const SS_IDS = ['ssAgain','ssAudience','ssBrand','ssChars','ssClear','ssCopy','ssCta','ssCtaText','ssEmpty','ssEngine','ssGo','ssHook','ssIdea','ssJson','ssKeywords','ssNote','ssPlatform','ssResult','ssSend','ssSeries','ssStructure','ssToast','ssTone'];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
const report = {};

async function shot(name, url, w, h, ids) {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 800));
  const info = await page.evaluate((ids) => ({
    missing: ids.filter((id) => !document.getElementById(id)),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    templates: document.querySelectorAll('#grid .tpl').length,
    title: document.title,
  }), ids);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: name.includes('full') });
  report[name] = { ...info, errors, file };
  await page.close();
}

await shot('home-desktop', 'http://127.0.0.1:4455/', 1440, 1000, APP_IDS);
await shot('home-mobile', 'http://127.0.0.1:4455/', 390, 844, APP_IDS);
await shot('home-full', 'http://127.0.0.1:4455/', 1440, 1000, APP_IDS);
await shot('script-desktop', 'http://127.0.0.1:4455/script', 1440, 1000, SS_IDS);
await shot('script-mobile', 'http://127.0.0.1:4455/script', 390, 844, SS_IDS);

console.log(JSON.stringify(report, null, 2));
await browser.close();
