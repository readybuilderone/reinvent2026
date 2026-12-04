// Drives the served app in headless Chrome over CDP, asserts behavior, and writes screenshots.
// Usage: node tools/drive.mjs http://127.0.0.1:8743/reinvent2026/
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8743/reinvent2026/';
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), '..', '.cache', 'shots');
mkdirSync(SHOTS, { recursive: true });
const PORT = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'cdp-'))}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl; } catch { await sleep(200); }
}
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
const problems = [];
const loadWaiters = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(msg.params.type)) problems.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  if (msg.method === 'Page.loadEventFired') loadWaiters.splice(0).forEach((r) => r());
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${expression}\n${r.exceptionDetails.exception?.description}`);
  return r.result.value;
};
const waitFor = async (expr, label, timeout = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await evaluate(`!!(${expr})`)) return; await sleep(60); }
  throw new Error(`timeout waiting for ${label}`);
};
const results = [];
const check = (ok, label, detail = '') => { results.push({ ok, label, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`); };
const viewport = (width, height, mobile = false) => { vp = { width, height, mobile }; return send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); };
const scheme = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
const go = async (path, ready = '.view') => {
  const loaded = new Promise((r) => loadWaiters.push(r));
  await send('Page.navigate', { url: BASE + path });
  await loaded;
  await waitFor(`document.querySelector(${JSON.stringify(ready)})`, `${path} ready`);
  await sleep(150);
};
let vp = { width: 1440, height: 900, mobile: false };
const shot = async (name, full = false) => {
  if (full) {
    await send('Emulation.setDeviceMetricsOverride', { ...vp, height: Math.min(6000, await evaluate('document.documentElement.scrollHeight')), deviceScaleFactor: 1 });
    await sleep(300);
  }
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  if (full) await send('Emulation.setDeviceMetricsOverride', { ...vp, deviceScaleFactor: 1 });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
};
const click = (sel) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim().replace(/\\s+/g, ' ') ?? null`);
const typeInto = async (sel, value) => {
  await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.select?.(); })()`);
  await send('Input.insertText', { text: value });
};
const count = async () => Number((await text('#count strong')) ?? NaN);

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');

try {
  await viewport(1440, 900);
  await scheme('light');
  await go('', '.tile');
  check(await evaluate(`document.querySelectorAll('.tile').length`) === 18, 'landscape map renders 18 topic tiles');
  const clipped = () => evaluate(`[...document.querySelectorAll('.tile')].filter(b => b.scrollWidth > b.clientWidth + 1 || b.lastElementChild.offsetTop + b.lastElementChild.offsetHeight > b.clientHeight - 4).map(b => b.dataset.focus)`);
  check((await clipped()).length === 0, 'no treemap tile clips its text on desktop', (await clipped()).join(','));
  check((await text('#focus h3'))?.startsWith('人工智能'), 'focus panel defaults to the largest topic', await text('#focus h3'));
  await shot('desktop-1-map');
  await shot('desktop-1-map-full', true);
  await click('.tile[data-focus="topic:Security & Identity"]');
  await sleep(100);
  check((await text('#focus h3'))?.startsWith('安全与身份'), 'clicking a tile refocuses the panel');
  check((await evaluate('location.search')).includes('f=topic%3ASecurity'), 'focus is reflected in the URL', await evaluate('location.search'));
  await click('#focus .bar-row[data-focus^="area:"]');
  await sleep(100);
  check(await evaluate(`document.querySelector('#focus .crumb') !== null`), 'drilling into an area shows a breadcrumb', await text('#focus h3'));
  await evaluate('scrollTo(0, 0)');
  await go('?map=table', '.ttable');
  check(await evaluate(`document.querySelectorAll('.ttable tbody tr').length`) === 18, 'table view lists all 18 topics');

  await go('?view=foryou', '#pf');
  check((await text('#recs h2')) === '先选一个快速开始', 'for-you starts with an empty state when no profile');
  await click('[data-preset="0"]');
  await waitFor(`document.querySelector('#rec-list .card')`, 'recommendations');
  const firstRec = await evaluate(`[...document.querySelectorAll('#rec-list .card')].slice(0,3).map(c => c.dataset.id + ': ' + [...c.querySelectorAll('.why')].map(w => w.textContent).join(' | '))`);
  check(firstRec.length === 3 && firstRec.every((r) => r.includes('|')), 'recommendations carry visible reasons', firstRec[0]);
  const recHead = await text('#recs h2');
  await click('input[name="level"][value="expert"]');
  await sleep(100);
  const afterLevel = await evaluate(`document.querySelector('#rec-list .card').dataset.id`);
  const lvl = await evaluate(`document.querySelector('#rec-list .card .lvl').textContent`);
  check(/^(400|500)/.test(lvl), 'switching to expert reorders toward 400/500 sessions', `${afterLevel} ${lvl}`);
  await click('input[name="level"][value="mid"]');
  await sleep(100);
  await click('#rec-list .card [data-act="want"]');
  check((await text('#list-badge')) === '1', 'marking 想看 updates the list badge');
  check(await evaluate(`Object.keys(JSON.parse(localStorage.getItem('reinvent2026:v1')).progress).length === 1`), 'progress persisted to localStorage');
  check(await evaluate(`JSON.parse(localStorage.getItem('reinvent2026:v1')).profile.interests.length === 3`), 'profile persisted to localStorage');
  await evaluate('scrollTo(0,0)');
  await shot('desktop-2-foryou');
  console.log('  for-you header:', recHead);

  await go('?view=learn', '#pick');
  await shot('desktop-3-learn-picker');
  await go('?view=learn&a=service%3AKiro', '.stage');
  const stages = await evaluate(`[...document.querySelectorAll('.stage h2')].map(h => h.textContent.trim())`);
  check(stages.length >= 3, 'Kiro path has ordered stages', stages.join(' / '));
  const levelsInOrder = await evaluate(`[...document.querySelectorAll('.stage')].map(st => [...st.querySelectorAll('.lvl')].map(l => parseInt(l.textContent) || 0))`);
  const flat = levelsInOrder.map((a) => Math.max(...a));
  check(flat.every((v, i) => i === 0 || v >= flat[i - 1]), 'stages run from foundational to expert', JSON.stringify(levelsInOrder));
  const recOrder = await evaluate(`[...document.querySelectorAll('.stage')].every(st => { const r = [...st.querySelectorAll('.stage-items > .card .rec')].map(x => ['rec-likely','rec-unsure','rec-unlikely'].findIndex(c => x.classList.contains(c))); return r.every((v,i) => i === 0 || v >= r[i-1]); })`);
  check(recOrder, 'within each stage, likely-recorded formats come first');
  await click('.stage .card [data-act="watched"]');
  await sleep(50);
  check((await text('.progress-label strong'))?.startsWith('已看 1'), 'marking 已看 advances path progress', await text('.progress-label strong'));
  await evaluate(`window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return o(b); }; HTMLAnchorElement.prototype.click = function () { window.__dl = this.download; };`);
  await click('[data-export="download"]');
  const md = await evaluate(`window.__blobs[0].text()`);
  check(md.startsWith('# 学习路径: Kiro') && md.includes('- [x]') && md.includes('youtube.com/results?search_query=AWS+re%3AInvent+2026+'), 'Markdown export has title, checked item and YouTube search links', await evaluate('window.__dl'));
  writeFileSync(join(SHOTS, 'export-kiro-path.md'), md);
  await click('[data-expand]');
  await sleep(100);
  check(await evaluate(`document.querySelectorAll('.stage-items .card').length > 12`), 'expanding a stage reveals the rest of it');
  await evaluate('scrollTo(0,0)');
  await shot('desktop-4-learn-path');

  await go('?view=search', '#q');
  const total = await count();
  check(total === 2027, 'search starts with every session', String(total));
  check(await evaluate(`document.querySelectorAll('#results .card').length`) <= 60, 'results are paged, not all rendered', `${await evaluate(`document.querySelectorAll('#results .card').length`)} cards`);
  await typeInto('#q', 'kiro');
  await sleep(50);
  const kiro = await count();
  check(kiro > 0 && kiro < total, 'typing a query narrows results', String(kiro));
  const ms = await evaluate(`(() => { const el = document.querySelector('#q'); const t = []; for (const q of ['a', 'ag', 'age', 'agen', 'agent']) { const t0 = performance.now(); el.value = q; el.dispatchEvent(new Event('input')); t.push(performance.now() - t0); } el.value = 'kiro'; el.dispatchEvent(new Event('input')); return t.map(x => x.toFixed(1)); })()`);
  check(ms.every((x) => Number(x) < 50), 'each keystroke re-query plus render stays under 50 ms', ms.join(', '));
  await click('input[data-facet="level"][value="300"]');
  await sleep(50);
  const k300 = await count();
  check(k300 > 0 && k300 < kiro, 'checking a facet narrows results further', String(k300));
  const lvCounts = await evaluate(`[...document.querySelectorAll('#opts-level .opt-n')].map(n => n.textContent)`);
  check(lvCounts.filter((n) => Number(n) > 0).length > 1, 'sibling level counts stay visible after selecting one', lvCounts.join(','));
  const url = await evaluate('location.search');
  check(url.includes('q=kiro') && url.includes('level=300'), 'filter state is in the URL', url);
  await go(`?${url.slice(1)}`, '#count strong');
  check((await count()) === k300 && (await evaluate(`document.querySelector('#q').value`)) === 'kiro' && await evaluate(`document.querySelector('input[data-facet="level"][value="300"]').checked`), 'reloading the URL restores the same view');
  await shot('desktop-5-search');
  await typeInto('#q', '智能体');
  await sleep(50);
  check((await count()) > 0, 'Chinese label search finds sessions', String(await count()));

  await click('#results .card [data-open]');
  await waitFor(`document.querySelector('#dlg').open`, 'dialog');
  const yt = await evaluate(`document.querySelector('#dlg .rec-note a').href`);
  check(/^https:\/\/www\.youtube\.com\/results\?search_query=AWS\+re%3AInvent\+2026\+[A-Z0-9-]+$/.test(yt), 'detail links to a YouTube search, not a video', yt);
  check((await evaluate('location.search')).includes('s='), 'open session is in the URL');
  await shot('desktop-6-detail');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(200);
  check(!(await evaluate(`document.querySelector('#dlg').open`)) && !(await evaluate('location.search')).includes('s='), 'Escape closes the dialog and clears it from the URL');
  await go('?s=KEY003-OF10', '#dlg[open]');
  check((await text('#dlg-title')) === 'Data & AI Keynote' && await evaluate(`[...document.querySelectorAll('#dlg .slots .pill')].some(p => p.textContent === '分流场')`), 'a mirror code opens its source session with overflow slots folded in');

  await go('?view=list', '.list-group');
  check(await evaluate(`document.querySelectorAll('.list-group .card').length === Object.keys(JSON.parse(localStorage.getItem('reinvent2026:v1')).progress).length`), 'my list shows every marked session', await text('.path-tools > span'));
  await shot('desktop-7-list');

  await scheme('dark');
  await go('', '.tile');
  await shot('desktop-8-map-dark');
  await go('?view=learn&a=area%3AAgentic%20AI', '.stage');
  await shot('desktop-9-learn-dark');
  await scheme('light');

  await viewport(390, 844, true);
  await go('', '.tile');
  await shot('mobile-1-map');
  const clippedM = await evaluate(`[...document.querySelectorAll('.tile')].filter(b => b.scrollWidth > b.clientWidth + 1 || b.lastElementChild.offsetTop + b.lastElementChild.offsetHeight > b.clientHeight - 4).map(b => b.dataset.focus)`);
  check(clippedM.length === 0, 'no treemap tile clips its text on mobile', clippedM.join(','));
  await evaluate(`document.querySelector('.landscape').scrollIntoView()`);
  await shot('mobile-1b-treemap');
  await evaluate(`document.querySelector('#svc-h').scrollIntoView()`);
  await shot('mobile-1c-services');
  await shot('mobile-1-map-full', true);
  check(await evaluate(`document.documentElement.scrollWidth <= 390`), 'no horizontal overflow on a 390px phone', String(await evaluate('document.documentElement.scrollWidth')));
  await go('?view=foryou', '#rec-list .card');
  await evaluate(`document.querySelector('#recs').scrollIntoView()`);
  await shot('mobile-2-foryou-recs');
  await go('?view=learn&a=service%3AKiro', '.stage');
  await shot('mobile-3-learn');
  await go('?view=search&tag=New%20launch', '#count strong');
  check((await count()) === 146, 'new launch filter via URL', String(await count()));
  await shot('mobile-4-search');
  await click('#results .card [data-open]');
  await waitFor(`document.querySelector('#dlg').open`, 'dialog');
  await shot('mobile-5-detail');
  for (const p of ['', '?view=foryou', '?view=learn', '?view=list', '?view=search']) {
    await go(p, '.view');
    const w = await evaluate('document.documentElement.scrollWidth');
    if (w > 390) check(false, `mobile overflow on ${p || 'map'}`, String(w));
  }
  await scheme('dark');
  await go('?view=foryou', '#rec-list .card');
  await shot('mobile-6-foryou-dark');
} catch (e) {
  check(false, 'driver error', e.message);
}

check(problems.length === 0, 'no console errors or exceptions', problems.join(' || '));
ws.close();
chrome.kill();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
