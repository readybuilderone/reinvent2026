// Drives the served app in headless Chrome over CDP, asserts behavior, and writes screenshots.
// Usage: node tools/drive.mjs http://127.0.0.1:8743/reinvent2026/
// Talk checks run when the served site has data/talks.json; otherwise the missing-index state is checked.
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
const THIRD_PARTY = /^https:\/\/([\w-]+\.)*(youtube(-nocookie)?\.com|ytimg\.com|googlevideo\.com|google\.com|doubleclick\.net|gstatic\.com|googleapis\.com)\//;
const noise = [];
let expected404 = ['data/talks.json'];
const report = (textMsg, url = '') => {
  if (THIRD_PARTY.test(url)) noise.push(`${textMsg} [${url}]`);
  else if (expected404.some((path) => url.endsWith(path) && /404/.test(textMsg))) noise.push(`expected 404: ${url}`);
  else problems.push(`${textMsg}${url ? ` [${url}]` : ''}`);
};
const loadWaiters = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') { const d = msg.params.exceptionDetails; report(`exception: ${d.exception?.description ?? d.text}`, d.url ?? d.stackTrace?.callFrames[0]?.url); }
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(msg.params.type)) report(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`, msg.params.stackTrace?.callFrames[0]?.url);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') report(`log: ${msg.params.entry.text}`, msg.params.entry.url);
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
const realClick = async (sel) => {
  // Rows with content-visibility take their real height a frame after the jump, which moves the target.
  const r = await evaluate(`(async () => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); for (let k = 0; k < 3; k++) await new Promise(requestAnimationFrame); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + Math.min(b.width / 2, 40), y: b.top + b.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
};
const param = async (k) => evaluate(`new URLSearchParams(location.search).get(${JSON.stringify(k)})`);
const activeCue = () => evaluate(`Number(document.querySelector('#full .cue.on')?.dataset.i ?? -1)`);
const inBox = (i) => evaluate(`(() => { const el = document.querySelector('#full .cue[data-i="${i}"]'); const box = document.querySelector('#box'); const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; })()`);
const getJson = async (path) => { const r = await fetch(BASE + path); return r.ok ? r.json() : null; };
const fmt = (t) => { const s = Math.floor(t), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n) => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
const rect = (sel) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r && { top: r.top, bottom: r.bottom, left: r.left, width: r.width, height: r.height }; })()`);
// Like the real IFrame API, the fake replaces the #yt div with an iframe; made counts player constructions.
const FAKE_YT = `
  window.__yt = { time: 0, seeks: [], playing: false, made: 0 };
  window.YT = { Player: class { constructor(el, o) { __yt.made++; __yt.opts = o; const f = document.createElement('iframe'); f.id = el.id; el.replaceWith(f); setTimeout(() => o.events.onReady({ target: this }), 50); }
    seekTo(t) { __yt.time = t; __yt.seeks.push(t); } playVideo() { __yt.playing = true; } getCurrentTime() { return __yt.time; } destroy() {} } };`;
const stored = () => evaluate(`JSON.parse(localStorage.getItem('reinvent2026:v1') ?? '{}')`);

async function talkChecks() {
  const index = await getJson('data/talks.json');
  if (!index) {
    console.log('  no data/talks.json served: checking the missing-index state');
    await go('', '.tile');
    check(await evaluate(`!document.querySelector('#nav a[data-view="talks"]')`), 'nav hides 录像字幕 when there is no talk index');
    await go('?view=talks', '.empty-state');
    check((await text('.empty-state h2')) === '录像整理中', 'talks view shows 录像整理中 without an index');
    return;
  }
  async function layoutChecks(tag, n) {
    const phone = vp.width <= 860;
    const W = vp.width, H = vp.height;
    const stub = (await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_YT })).identifier;
    const mid = Math.floor(big.cues.length / 2);
    await go(`?view=talk&v=${big.video}&t=${big.cues[mid].t}`, '#player[data-state="ready"]');
    await evaluate(`(() => { const f = document.querySelector('#player iframe'); f.__probe = 'kept'; window.__detached = 0;
      new MutationObserver((ms) => { for (const m of ms) for (const x of m.removedNodes) if (x === f || x.contains?.(f)) __detached++; }).observe(document.body, { childList: true, subtree: true }); })()`);
    const headerBottom = (await rect('.top')).bottom;
    const activeVisible = () => evaluate(`(() => { const r = document.querySelector('#full .cue.on').getBoundingClientRect(); const top = ${phone} ? document.querySelector('.talk-stick').getBoundingClientRect().bottom : document.querySelector('#box').getBoundingClientRect().top; return r.top >= top - 1 && r.bottom <= innerHeight + 1; })()`);
    const size = {};
    for (const key of ['balanced', 'script', 'video']) {
      await click(`[data-set-layout="${key}"]`);
      await sleep(400);
      const m = size[key] = { player: await rect('#player'), now: await rect('#now'), script: await rect('.p-script') };
      const label = `${tag} ${key}:`;
      console.log(`  ${label} player ${m.player.width.toFixed(0)}x${m.player.height.toFixed(0)} at top ${m.player.top.toFixed(0)}, transcript column ${m.script.width.toFixed(0)} px`);
      check(await evaluate(`document.querySelector('.talk-layout').dataset.layout === '${key}' && document.querySelector('[data-set-layout="${key}"]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('[data-set-layout][aria-pressed="true"]').length === 1`), `${label} the layout control marks the chosen layout`);
      check(await evaluate(`document.documentElement.scrollWidth <= ${W}`), `${label} no horizontal overflow`, String(await evaluate('document.documentElement.scrollWidth')));
      if (key === 'balanced') {
        check(m.player.bottom <= H && (phone ? m.player.width >= W - 1 && !(await vis('#now')) : await activeVisible()), `${label} the default layout shows the whole player beside the active cue`);
      } else if (key === 'script') {
        check(await vis('#full') && await activeVisible(), `${label} the transcript shows the active cue after the switch`);
        if (phone) {
          check(m.player.width < 0.5 * W && m.player.left > W / 2 && m.player.top >= headerBottom - 1, `${label} the video shrinks to a mini player at the top right`, `${m.player.width.toFixed(0)} px wide at x ${m.player.left.toFixed(0)}`);
          check(await vis('.tl') && await vis('#fs'), `${label} the timeline and 全屏看 stay beside the mini player`);
        } else {
          check(m.script.width > 1.4 * size.balanced.script.width && m.player.width <= 340, `${label} the transcript becomes the wide column and the player shrinks`, `transcript ${size.balanced.script.width.toFixed(0)} -> ${m.script.width.toFixed(0)}, player ${m.player.width.toFixed(0)}`);
          const ch = await rect('.chap-dir');
          check(await vis('.chap-dir') && ch.top < H && ch.left < m.script.left && await evaluate(`[...document.querySelectorAll('#full .cue.on .en, #full .cue.on .zh')].every(e => parseFloat(getComputedStyle(e).fontSize) >= 17) && document.querySelector('#full .cue.on .zh').getBoundingClientRect().top >= document.querySelector('#full .cue.on .en').getBoundingClientRect().bottom - 1`),
            `${label} the chapter directory sits under the player and cues stay stacked in a larger font`);
        }
      } else {
        const nowOn = await vis('#now') && (await evaluate(`document.querySelector('#now').innerText.trim().length`)) > 0;
        check(!(await vis('.p-script')) && nowOn && await vis('.tab-chapters') && !(await vis('.tab-script')), `${label} the transcript is hidden, the caption shows and the panel tabs stay reachable`);
        const fits = phone ? m.player.width >= W - 1 : m.player.width >= size.balanced.player.width && (m.player.width >= (await rect('.talk-layout')).width - 1 || H - m.now.bottom < 48);
        check(m.player.top >= headerBottom - 1 && m.now.bottom <= H && fits,
          `${label} the video is ${phone ? 'full width' : 'as large as the viewport allows'} with the whole player and caption on screen`, `player ${size.balanced.player.width.toFixed(0)} -> ${m.player.width.toFixed(0)} px, caption bottom ${m.now.bottom.toFixed(0)} of ${H}`);
      }
      await shot(`${tag}-${n}-layout-${key}`);
      await realClick('#fs');
      await waitFor(`document.fullscreenElement?.id === 'talk-stage'`, `${key} fullscreen`, 3000).catch(() => {});
      await sleep(300);
      check(await evaluate(`document.fullscreenElement?.id === 'talk-stage' && document.querySelector('#now').checkVisibility()`) && (await rect('#player')).height > 0.6 * H, `${label} 全屏看 still fills the screen with the caption`);
      await realClick('#fs');
      await sleep(300);
    }
    if (phone) {
      const k = 2;
      await click(`.chaps li:nth-child(${k + 1}) a`);
      await sleep(200);
      const c = big.cues[big.chapters[k].cue];
      check(await evaluate(`__yt.seeks.at(-1)`) === c.t && await vis('.p-chapters') && (await evaluate(`document.querySelector('#now .now-zh').textContent`)) === c.zh, `${tag} video: tapping a chapter plays it and keeps the chapter list with the caption`);
    }
    await click('[data-tab-btn="keywords"]');
    await click('[data-kw="0"]');
    await sleep(200);
    check(await evaluate(`document.querySelector('.talk-layout').dataset.layout === 'balanced'`) && await vis('#results') && (await text('#fbar strong')) === String(big.keywords[0].cues.length), `${tag} video: a keyword filter switches to 均衡 so the filtered transcript shows`);
    await click('#unfilter');
    await click('[data-set-layout="script"]');
    await sleep(300);
    if (!phone) {
      await click('.chap-dir li:nth-child(4) a');
      await sleep(400);
      check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[big.chapters[3].cue].t && (await activeCue()) === big.chapters[3].cue && await inBox(big.chapters[3].cue), `${tag} script: clicking a chapter in the directory jumps the transcript there`);
    }
    check(await evaluate(`document.querySelector('#player iframe')?.__probe === 'kept' && __detached === 0 && __yt.made === 1`), `${tag}: every layout switch keeps the same player iframe in place and never re-creates the player`,
      `probe ${await evaluate(`document.querySelector('#player iframe')?.__probe`)}, detached ${await evaluate('__detached')}, players made ${await evaluate('__yt.made')}`);
    await go(`?view=talk&v=${big.video}`, '#player[data-state="ready"]');
    check(await evaluate(`document.querySelector('.talk-layout').dataset.layout === 'script' && document.querySelector('[data-set-layout="script"]').getAttribute('aria-pressed') === 'true'`) && (await stored()).talkLayout === 'script' && (await stored()).talkMode,
      `${tag}: the chosen layout persists across reload beside the display mode`, JSON.stringify({ talkLayout: (await stored()).talkLayout, talkMode: (await stored()).talkMode }));
    await scheme('dark');
    await click(`[data-set-layout="${phone ? 'script' : 'video'}"]`);
    await sleep(300);
    await shot(`${tag}-${n}-layout-${phone ? 'script' : 'video'}-dark`);
    await scheme('light');
    await click('[data-set-layout="balanced"]');
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: stub });
  }

  const files = Object.fromEntries(await Promise.all(index.talks.map(async (t) => [t.video, await getJson(`data/talks/${t.video}.json`)])));
  const big = index.talks.map((t) => files[t.video]).sort((a, b) => b.cues.length - a.cues.length)[0];
  const hitCount = (q) => Object.values(files).reduce((n, t) => n + t.cues.filter((c) => c.en.toLowerCase().includes(q.toLowerCase()) || c.zh.toLowerCase().includes(q.toLowerCase())).length, 0);
  const enTerm = big.keywords.map((k) => k.en).find((en) => hitCount(en) > 0);
  const zhTerm = big.cues[Math.floor(big.cues.length / 2)].zh.match(/[一-鿿]{2}/)[0];
  const cueAtT = (t) => { let a = 0; for (let i = 0; i < big.cues.length; i++) if (big.cues[i].t <= t + 0.3) a = i; return a; };
  const chapterOf = (i) => big.chapters.filter((c) => c.cue <= i).length - 1;
  console.log(`  talk fixture: ${index.talks.length} talks, biggest ${big.session} with ${big.cues.length} cues; search terms "${enTerm}" / "${zhTerm}"`);

  await viewport(1440, 900);
  await scheme('light');
  await go('?view=talks', '.talk-card');
  check(await evaluate(`!!document.querySelector('#nav a[data-view="talks"][aria-current]')`), 'nav shows 录像字幕 and marks it current');
  check(await evaluate(`document.querySelectorAll('.talk-card').length`) === index.talks.length, 'talk list renders one card per indexed talk');
  const sections = await evaluate(`[...document.querySelectorAll('.talks-sec')].filter(x => x.querySelector('.talk-card')).map(x => [x.querySelector('h2').firstChild.textContent.trim(), x.querySelectorAll('.talk-card').length])`);
  check(sections[0]?.[0] === '主题演讲' && sections.reduce((n, [, c]) => n + c, 0) === index.talks.length, 'talk list groups talks by session type with keynotes first', JSON.stringify(sections));
  check(await evaluate(`document.querySelectorAll('.kw-cloud .chip').length`) > 5, 'global keyword cloud renders', String(await evaluate(`document.querySelectorAll('.kw-cloud .chip').length`)));
  await shot('desktop-10-talks');

  for (const [lang, term] of [['English', enTerm], ['Chinese', zhTerm]]) {
    await go('?view=talks', '#tq');
    await typeInto('#tq', term);
    await waitFor(`document.querySelector('#hits .cue')`, `${lang} search hits`);
    const n = Number(await text('#talks-body .count strong'));
    check(n === hitCount(term), `cross-talk ${lang} search counts every matching cue`, `${term}: ${n} shown, ${hitCount(term)} expected`);
    check(await evaluate(`[...document.querySelectorAll('#hits .cue')].slice(0, 5).every(c => c.querySelector('mark'))`), `${lang} hits highlight the match`);
    check(await evaluate(`!document.querySelector('#hits a[href*="youtube.com"]')`), `${lang} hit rows carry no YouTube link`);
    if (lang === 'English') await shot('desktop-11-talks-search');
    const first = await evaluate(`(() => { const a = document.querySelector('#hits .cue-a'); return { href: a.getAttribute('href'), talk: a.querySelector('.cue-talk').textContent }; })()`);
    await click('#hits .cue-a');
    await waitFor(`document.querySelector('#full .cue')`, 'talk page from hit');
    const v = await param('v'), t = Number(await param('t'));
    const hitTalk = Object.values(files).find((x) => x.video === v);
    check((await param('view')) === 'talk' && hitTalk?.session === first.talk && hitTalk.cues.some((c) => c.t === t), `clicking a ${lang} hit opens ?view=talk&v=..&t=.. at that cue`, first.href);
  }

  await go('?view=talks', '.kw-cloud .chip');
  const kwEn = await evaluate(`new URL(document.querySelector('.kw-cloud .chip').href).searchParams.get('kw')`);
  await click('.kw-cloud .chip');
  await waitFor(`document.querySelector('#hits .cue')`, 'keyword mentions');
  const kwExpected = Object.values(files).reduce((n, t) => n + (t.keywords.find((k) => k.en.toLowerCase() === kwEn.toLowerCase())?.cues.length ?? 0), 0);
  const kwShown = Number(await text('#talks-body .count strong'));
  check((await param('kw')) === kwEn && kwShown === kwExpected, 'keyword click lists every mention across talks', `${kwEn}: ${kwShown} / ${kwExpected}`);
  await shot('desktop-12-keyword');

  const t0 = Date.now();
  await go(`?view=talk&v=${big.video}`, '#full .cue');
  const loadMs = Date.now() - t0;
  check(await evaluate(`document.querySelectorAll('#full .cue').length`) === big.cues.length, 'talk page renders every cue', `${big.cues.length} cues, navigation to ready ${loadMs} ms`);
  const reRender = await evaluate(`(async () => { const t0 = performance.now(); history.pushState(null, '', '?view=talks'); dispatchEvent(new PopStateEvent('popstate')); history.pushState(null, '', '?view=talk&v=${big.video}'); dispatchEvent(new PopStateEvent('popstate')); while (document.querySelectorAll('#full .cue').length !== ${big.cues.length}) await new Promise(r => setTimeout(r)); return performance.now() - t0; })()`);
  check(reRender < 400, 'rendering a cached talk stays under 400 ms', `${reRender.toFixed(0)} ms for ${big.cues.length} cues`);
  check(await evaluate(`document.querySelectorAll('.chaps li').length`) === big.chapters.length, 'chapters panel lists every chapter');
  check(await evaluate(`document.querySelectorAll('.launches li').length`) === big.launches.length, 'launch panel lists every launch');
  check(await evaluate(`document.querySelectorAll('[data-kw]').length`) === big.keywords.length, 'keyword panel lists every keyword');
  check((await text('.chaps li strong')) === big.chapters[0].title, 'chapter shows its Chinese title', await text('.chaps li strong'));
  check(await evaluate(`!document.querySelector('#full a[href*="youtube.com"]') && document.querySelector('.talk-head a[href^="https://www.youtube.com/watch"]')?.textContent === '在 YouTube 打开'`), 'cue rows carry no YouTube link; the header keeps one');
  check(await evaluate(`document.querySelectorAll('.tl-seg').length`) === big.chapters.length && await evaluate(`document.querySelectorAll('.tl-dot').length`) === big.launches.length,
    'timeline shows one segment per chapter and one dot per launch', `${await evaluate(`document.querySelectorAll('.tl-seg').length`)} / ${await evaluate(`document.querySelectorAll('.tl-dot').length`)}`);
  check((await evaluate(`document.querySelectorAll('.tl-seg')[1]?.title`)) === `${fmt(big.cues[big.chapters[1].cue].t)} ${big.chapters[1].title}`, 'a timeline segment is titled with its chapter time and name', await evaluate(`document.querySelectorAll('.tl-seg')[1]?.title`));
  const segW = await evaluate(`[...document.querySelectorAll('.tl-seg')].map(a => a.getBoundingClientRect().width)`);
  const tlW = (await rect('.tl')).width;
  const spanW = (k) => (tlW * ((big.chapters[k + 1] ? big.cues[big.chapters[k + 1].cue].t : big.duration) - big.cues[big.chapters[k].cue].t)) / big.duration;
  check(segW.every((w, k) => Math.abs(w - spanW(k)) < 1.5), 'segment widths follow chapter durations', segW.slice(0, 4).map((w) => w.toFixed(0)).join(','));
  const ovItems = await evaluate(`document.querySelectorAll('.overview li').length`);
  check(Array.isArray(big.overview) && ovItems === big.overview.length && (await text('.overview li span:last-child')) === big.overview[0].zh, '这场讲了什么 lists every overview takeaway', `${ovItems} shown, ${big.overview?.length ?? 'no overview in data'}`);
  check(await evaluate(`document.querySelector('.overview').open`), 'a first visit opens 这场讲了什么');
  const pl = await rect('#player');
  console.log(`  desktop talk layout: player top ${pl.top.toFixed(0)} px, bottom ${pl.bottom.toFixed(0)} px of 900`);
  check(pl.bottom <= 900, 'on a 1440x900 desktop the whole player is above the fold', `bottom ${pl.bottom.toFixed(0)}`);
  check(await evaluate(`document.querySelector('#full .cue[data-i="7"] .en').textContent`) === big.cues[7].en, 'cue text is escaped, not parsed as HTML', big.cues[7].en);

  const vis = (sel) => evaluate(`!!document.querySelector(${JSON.stringify(sel)})?.checkVisibility()`);
  await click('[data-set-mode="zh"]');
  check(!(await vis('#full .cue .en')) && (await vis('#full .cue .zh')), '只看中文 hides English lines');
  await go(`?view=talk&v=${big.video}`, '#full .cue');
  check(!(await vis('#full .cue .en')) && (await evaluate(`document.querySelector('[data-set-mode="zh"]').getAttribute('aria-pressed')`)) === 'true', 'display mode persists across reload');
  check(await evaluate(`(() => { const v = JSON.parse(localStorage.getItem('reinvent2026:v1')); return v.talkMode === 'zh' && typeof v.progress === 'object'; })()`), 'display mode stored beside existing progress in the same key');
  await click('[data-set-mode="en"]');
  check((await vis('#full .cue .en')) && !(await vis('#full .cue .zh')), '只看英文 hides Chinese lines');
  await click('[data-set-mode="both"]');
  check((await vis('#full .cue .en')) && (await vis('#full .cue .zh')), '中英对照 shows both');

  await waitFor(`document.querySelector('#player').dataset.state !== 'loading'`, 'player settles', 25000).catch(() => {});
  const ytState = await evaluate(`document.querySelector('#player').dataset.state`);
  const iframeSrc = await evaluate(`document.querySelector('#player iframe')?.src ?? ''`);
  console.log(`  YouTube player in headless Chrome: state=${ytState} iframe=${iframeSrc.slice(0, 80)}`);
  check(!iframeSrc || iframeSrc.startsWith('https://www.youtube.com/embed/'), 'the player embeds from www.youtube.com, where the viewer is signed in', iframeSrc.slice(0, 60));
  await realClick('#full .cue[data-i="200"] .cue-x');
  await sleep(100);
  check(Number(await param('t')) === big.cues[200].t && (await activeCue()) === 200, 'clicking a cue updates URL t and highlights it', `t=${await param('t')}`);
  if (ytState === 'ready') {
    await sleep(2500);
    const real = await evaluate(`(() => { const p = YT.get('yt'); return { time: p.getCurrentTime(), state: p.getPlayerState() }; })()`);
    const a = await activeCue();
    check(real.time >= big.cues[200].t - 1 && real.time < big.cues[200].t + 10 && a >= 200 && a <= cueAtT(real.time), 'real YouTube player seeked to the clicked cue and the highlight follows its clock', `player time ${real.time.toFixed(1)} state ${real.state}, cue t ${big.cues[200].t}, active ${a}`);
  } else console.log(`  real player not ready (${ytState}): seek on the real player not verified`);
  await evaluate('scrollTo(0, 0)');
  await shot('desktop-13-talk');

  const stubId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_YT })).identifier;
  await go(`?view=talk&v=${big.video}`, '#player[data-state="ready"]');
  const setTime = async (t) => { await evaluate(`__yt.time = ${t}`); await sleep(600); };
  const target = Math.floor(big.cues.length / 3);
  await setTime(big.cues[target].t + 0.5);
  check((await activeCue()) === cueAtT(big.cues[target].t + 0.5) && await inBox(target), 'playback time drives the active cue and keeps it in view', `active ${await activeCue()} expected ${target}`);
  check(await evaluate(`Number(document.querySelector('.chaps li.on')?.dataset.ch)`) === chapterOf(target) && await evaluate(`Number(document.querySelector('.tl-seg.on')?.dataset.ch)`) === chapterOf(target), 'current chapter is highlighted in the panel and on the timeline');
  await click(`#full .cue[data-i="${target + 5}"] .cue-a`);
  check(await evaluate(`__yt.seeks.at(-1) === ${big.cues[target + 5].t} && __yt.playing`), 'clicking a cue calls seekTo(cue.t) and playVideo');
  const nowShown = () => evaluate(`document.querySelector('#now').innerText.replace(/\\s+/g, ' ').trim()`);
  const tc = big.cues[target + 5];
  const squash = (x) => x.replace(/\s+/g, ' ').trim();
  check((await nowShown()) === squash(`${tc.zh} ${tc.en}`), 'the caption under the video shows the clicked cue in Chinese and English', await nowShown());
  await click('[data-set-mode="zh"]');
  check((await nowShown()) === squash(tc.zh), '只看中文 leaves only Chinese in the caption under the video', await nowShown());
  await click('[data-set-mode="en"]');
  check((await nowShown()) === squash(tc.en), '只看英文 leaves only English in the caption under the video', await nowShown());
  await click('[data-set-mode="both"]');

  const gaps = big.launches.map((l, j) => Math.min(...big.launches.filter((_, k) => k !== j).map((o) => Math.abs(big.cues[o.cue].t - big.cues[l.cue].t)), Infinity));
  const lone = big.launches[gaps.indexOf(Math.max(...gaps))];
  await realClick(`.tl-dot[data-cue="${lone.cue}"]`);
  await sleep(100);
  const dotX = await evaluate(`(() => { const r = document.querySelector('.tl-dot[data-cue="${lone.cue}"]').getBoundingClientRect(); return r.left + r.width / 2; })()`);
  const headX = await evaluate(`(() => { const r = document.querySelector('#tl-head').getBoundingClientRect(); return r.left + r.width / 2; })()`);
  check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[lone.cue].t && Math.abs(dotX - headX) < 2, 'clicking a launch dot seeks to that launch and moves the playhead onto it', `${lone.name} at ${big.cues[lone.cue].t}, head ${headX.toFixed(0)} dot ${dotX.toFixed(0)}`);

  await evaluate('scrollTo(0, 0)');
  await realClick('#fs');
  await waitFor(`document.fullscreenElement?.id === 'talk-stage'`, 'stage fullscreen', 3000).catch(() => {});
  await sleep(300);
  const fsPlayer = await rect('#player');
  check(await evaluate(`document.fullscreenElement?.id === 'talk-stage' && document.querySelector('#now').checkVisibility()`) && (await nowShown()).length > 0 && (await text('#fs')) === '退出全屏' && fsPlayer.height > 0.6 * vp.height,
    '全屏看 puts the player, timeline and bilingual caption in fullscreen', `fullscreen ${await evaluate(`document.fullscreenElement?.id`)}, player ${fsPlayer.height.toFixed(0)} px, caption "${(await nowShown()).slice(0, 30)}"`);
  await shot('desktop-18-fullscreen');
  await realClick('#fs');
  await sleep(300);
  check(await evaluate(`!document.fullscreenElement`) && (await text('#fs')) === '全屏看 (带双语字幕)', '退出全屏 leaves fullscreen and restores the label');

  const fixed = big.cues.map((c, i) => (c.en0 ? i : -1)).filter((i) => i >= 0);
  check(fixed.length > 0 && await evaluate(`document.querySelectorAll('#full .cue-fix').length`) === fixed.length, 'every corrected cue offers 已校正', `${fixed.length} cues with en0 in data`);
  if (fixed.length) {
    const f = fixed[0];
    const before = { seeks: await evaluate('__yt.seeks.length'), t: await param('t') };
    const rowText = () => evaluate(`document.querySelector('#full .cue[data-i="${f}"]').innerText`);
    await realClick(`#full .cue[data-i="${f}"] .cue-fix`);
    const opened = { text: await rowText(), expanded: await evaluate(`document.querySelector('#full .cue[data-i="${f}"] .cue-fix').getAttribute('aria-expanded')`) };
    check(opened.text.includes(`原字幕：${big.cues[f].en0}`) && opened.expanded === 'true' && (await evaluate('__yt.seeks.length')) === before.seeks && (await param('t')) === before.t,
      '已校正 reveals the original caption without seeking', big.cues[f].en0);
    await realClick(`#full .cue[data-i="${f}"] .cue-fix`);
    check(!(await rowText()).includes('原字幕') && (await evaluate('__yt.seeks.length')) === before.seeks, 'a second tap on 已校正 hides it again');
  }
  if (ovItems) {
    await evaluate('scrollTo(0, 0)');
    if (!(await evaluate(`document.querySelector('.overview').open`))) await realClick('.overview summary');
    await realClick('.overview li:nth-child(2) a');
    await sleep(100);
    check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[big.overview[1].cue].t, 'clicking an overview takeaway seeks to its moment');
  }
  await sleep(800);
  await evaluate(`(() => { const box = document.querySelector('#box'); box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -400 })); box.scrollTop = 0; })()`);
  const far = Math.floor((big.cues.length * 2) / 3);
  await setTime(big.cues[far].t);
  check((await activeCue()) === far && (await evaluate(`document.querySelector('#box').scrollTop`)) === 0 && (await vis('#follow')), 'manual scroll pauses follow and offers 回到当前', `scrollTop ${await evaluate(`document.querySelector('#box').scrollTop`)}`);
  await click('#follow');
  await sleep(700);
  check(await inBox(far), '回到当前 scrolls back to the active cue');
  const longTasks = await evaluate(`(async () => { const lt = []; const po = new PerformanceObserver((l) => lt.push(...l.getEntries().map(e => e.duration))); po.observe({ type: 'longtask' }); for (let k = 0; k < 24; k++) { __yt.time = ${big.cues[far].t} + k * 1.7; await new Promise(r => setTimeout(r, 130)); } po.disconnect(); return lt; })()`);
  check(longTasks.every((d) => d < 50), 'following playback for 3 s causes no long task', longTasks.length ? longTasks.map((d) => d.toFixed(0)).join(',') : 'none');

  await typeInto('#sq', enTerm);
  await sleep(100);
  const inTalk = big.cues.filter((c) => c.en.toLowerCase().includes(enTerm.toLowerCase()) || c.zh.toLowerCase().includes(enTerm.toLowerCase())).length;
  check(await vis('#results') && !(await vis('#full')) && (await text('#fbar strong')) === String(inTalk), 'in-talk search filters the transcript', `${await text('#fbar strong')} / ${inTalk}`);
  await click('#unfilter');
  check(await vis('#full') && !(await vis('#results')), '返回完整字幕 restores the transcript');
  await click('[data-tab-btn="keywords"]');
  await click('[data-kw="0"]');
  check((await text('#fbar strong')) === String(big.keywords[0].cues.length) && (await evaluate(`document.querySelectorAll('#results .cue').length`)) === Math.min(60, big.keywords[0].cues.length), 'keyword click filters the transcript to its mentions', big.keywords[0].en);
  await shot('desktop-14-talk-keyword');
  await click('[data-kw="0"]');
  check(await vis('#full'), 'clicking the keyword again shows the whole transcript');
  await click('[data-tab-btn="launches"]');
  await shot('desktop-15-talk-launches');
  const launchSession = await evaluate(`document.querySelector('.launches [data-open]')?.dataset.open ?? null`);
  if (launchSession) {
    await evaluate(`document.querySelector('#full').dataset.probe = 'same'`);
    await click('.launches [data-open]');
    await waitFor(`document.querySelector('#dlg').open`, 'launch session dialog');
    check((await param('s')) === launchSession && (await param('view')) === 'talk', 'a launch links to a related session in the existing dialog', launchSession);
    await evaluate(`document.querySelector('#dlg').close()`);
    await sleep(200);
    check((await param('view')) === 'talk' && !(await param('s')) && (await evaluate(`document.querySelector('#full')?.dataset.probe`)) === 'same', 'closing that dialog returns to the talk without re-rendering');
  }
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: new URL(BASE).origin }).catch(() => {});
  const nowCue = await activeCue();
  await click('#share');
  await sleep(200);
  const clip = await evaluate(`navigator.clipboard.readText().catch(e => 'unreadable: ' + e.message)`);
  const shareUrl = new URL(`?view=talk&v=${big.video}&t=${big.cues[nowCue].t}`, BASE).href;
  check((clip === shareUrl || clip.startsWith('unreadable')) && (await evaluate('location.href')) === shareUrl, 'share copies a link to the current cue and puts it in the URL', clip);

  const session = index.talks.find((t) => t.video === big.video).session;
  const resumeT = big.cues[Math.floor(big.cues.length * 0.6)].t + 0.4;
  await setTime(resumeT);
  await click('.talk-head .eyebrow a');
  await waitFor(`document.querySelector('.talk-card')`, 'talk list after leaving');
  const resumeLink = await evaluate(`(() => { const a = [...document.querySelectorAll('.talk-card a')].find(a => a.textContent.startsWith('继续观看') && new URL(a.href).searchParams.get('v') === ${JSON.stringify(big.video)}); return a && { text: a.textContent, t: new URL(a.href).searchParams.get('t') }; })()`);
  check(resumeLink?.text === `继续观看 ${fmt(resumeT)}` && Number(resumeLink.t) === Math.floor(resumeT), 'after leaving a talk its card offers 继续观看 at the last position', JSON.stringify(resumeLink));
  await evaluate(`(() => { const v = JSON.parse(localStorage.getItem('reinvent2026:v1')); v.progress[${JSON.stringify(session)}] = 'want'; localStorage.setItem('reinvent2026:v1', JSON.stringify(v)); })()`);
  await go(`?view=talk&v=${big.video}`, '#player[data-state="ready"]');
  check(await evaluate(`__yt.opts.playerVars.start`) === Math.floor(resumeT) && (await text('#pmsg'))?.startsWith(`从上次看到的 ${fmt(resumeT)} 继续`) && (await activeCue()) === cueAtT(Math.floor(resumeT)),
    'reopening the talk without t starts from the saved position and says so', `start ${await evaluate(`__yt.opts.playerVars.start`)}, "${await text('#pmsg')}"`);
  await shot('desktop-19-talk-resumed');
  await realClick('#pmsg [data-cue]');
  check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[0].t && await evaluate(`document.querySelector('#pmsg').hidden`), '从头播放 plays from the first cue and clears the note');
  await setTime(big.duration * 0.9 + 1);
  check((await stored()).progress?.[session] === 'watched' && (await text('#toast')) === '已在「我的清单」里把这场标为已看', 'reaching 90% marks the session 已看 and says so', JSON.stringify((await stored()).progress));
  await setTime(big.duration * 0.95);
  check((await stored()).progress?.[session] === 'watched', 'playing on past 90% does not toggle 已看 off again');
  await setTime(big.duration - 5);
  await click('.talk-head .eyebrow a');
  await waitFor(`document.querySelector('.talk-card')`, 'talk list after finishing');
  check(!(await stored()).positions?.[big.video] && !(await evaluate(`[...document.querySelectorAll('.talk-card a')].some(a => a.textContent.startsWith('继续观看') && new URL(a.href).searchParams.get('v') === ${JSON.stringify(big.video)})`)),
    'finishing a talk forgets its position', JSON.stringify((await stored()).positions));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: stubId });
  await layoutChecks('desktop', 20);

  // The old desktop page was capped at 1240px: a 720x405 player and a 460px transcript at every size.
  for (const [w, h] of [[1440, 900], [1960, 830], [2560, 1440]]) {
    await viewport(w, h);
    const stub = (await send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_YT })).identifier;
    await go(`?view=talk&v=${big.video}`, '#player[data-state="ready"]');
    const tag = `${w}x${h}`;
    const m = {};
    for (const key of ['balanced', 'script', 'video']) {
      await click(`[data-set-layout="${key}"]`);
      await sleep(400);
      const r = m[key] = { player: await rect('#player'), stage: await rect('#talk-stage'), now: await rect('#now'), script: await rect('.p-script'), top: await rect('.top') };
      const font = await evaluate(`parseFloat(getComputedStyle(document.querySelector('#full .cue .en')).fontSize)`);
      console.log(`  ${tag} ${key}: player ${r.player.width.toFixed(0)}x${r.player.height.toFixed(0)}, transcript ${r.script ? r.script.width.toFixed(0) : '-'} px, cue ${font} px`);
      check(await evaluate(`document.documentElement.scrollWidth <= ${w}`), `${tag} ${key}: no horizontal overflow`, String(await evaluate('document.documentElement.scrollWidth')));
      check(r.player.top >= r.top.bottom - 1 && r.stage.bottom <= h, `${tag} ${key}: the whole stage (video, timeline${key === 'script' ? '' : ', caption'}) is inside the viewport`, `stage ${r.stage.top.toFixed(0)}-${r.stage.bottom.toFixed(0)} of ${h}`);
      if (key === 'balanced') {
        if (w >= 1960) check(r.player.width > 720 && r.script.width > 460, `${tag} balanced: the player and the transcript both grow past the old 720 px and 460 px`, `player ${r.player.width.toFixed(0)}, transcript ${r.script.width.toFixed(0)}`);
        if (r.script.width >= 640) check(font > 14, `${tag} balanced: a wide transcript column sets cues larger than the old 14 px`, `${font} px in a ${r.script.width.toFixed(0)} px column`);
        await click('[data-tab-btn="chapters"]');
        const p = await rect('.p-chapters');
        check(await vis('.chaps') && !(await vis('#full')) && p.left >= r.player.left + r.player.width && Math.min(h, p.bottom) - p.top > 100,
          `${tag} balanced: the 章节 tab shows the chapter list in the right column`, `visible ${(Math.min(h, p.bottom) - p.top).toFixed(0)} px at x ${p.left.toFixed(0)}`);
        await click('.chaps li:nth-child(3) a');
        await sleep(400);
        const c = big.chapters[2].cue;
        check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[c].t && await vis('#full') && (await activeCue()) === c && await inBox(c), `${tag} balanced: clicking a chapter plays it and returns to 字幕 at that line`);
        await shot(`wide-${tag}-balanced`);
        if (w === 1960) { await scheme('dark'); await sleep(200); await shot(`wide-${tag}-balanced-dark`); await scheme('light'); }
      } else if (key === 'script') {
        check(await vis('.chap-dir') && (await rect('.chap-dir')).top < h && r.script.width > m.balanced.script.width, `${tag} script: the chapter directory shows under the small player beside a wider transcript`);
        await click('.chap-dir li:nth-child(5) a');
        await sleep(400);
        const c = big.chapters[4].cue;
        check(await evaluate(`__yt.seeks.at(-1)`) === big.cues[c].t && (await activeCue()) === c && await inBox(c) && await evaluate(`document.querySelector('.chap-dir li.on')?.dataset.ch === '4'`), `${tag} script: clicking the chapter directory seeks there and highlights it`);
        await shot(`wide-${tag}-script`);
      } else {
        const p = await rect('.p-chapters');
        check(!(await vis('.p-script')) && !(await vis('.tab-script')) && await vis('.chaps') && p.top >= r.now.bottom && r.player.width >= m.balanced.player.width,
          `${tag} video: the transcript is hidden and the chapter panel sits below a video at least as large as in 均衡`, `player ${r.player.width.toFixed(0)} vs ${m.balanced.player.width.toFixed(0)}`);
        await shot(`wide-${tag}-video`);
      }
    }
    check(await evaluate(`__yt.made === 1`), `${tag}: layout switches never re-create the player`);
    await click('[data-set-layout="balanced"]');
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: stub });
  }
  await viewport(1440, 900);

  const blockedId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__opened = [];
    window.open = (url, name) => { __opened.push({ url, name }); return null; };
    window.YT = { Player: class { constructor(el, o) { setTimeout(() => o.events.onError({ data: 150 }), 50); } destroy() {} } };` })).identifier;
  await go(`?view=talk&v=${big.video}`, '#player[data-state="error"]');
  const pick = Math.floor(big.cues.length / 4);
  await click(`#full .cue[data-i="${pick}"] .cue-a`);
  await click(`#full .cue[data-i="${pick + 3}"] .cue-a`);
  const opened = await evaluate('__opened');
  const want = (i) => `https://www.youtube.com/watch?v=${big.video}&t=${Math.floor(big.cues[i].t)}s`;
  check(opened.length === 2 && opened[0].url === want(pick) && opened[1].url === want(pick + 3) && opened[0].name && opened[0].name === opened[1].name,
    'when YouTube refuses the embed, clicking a cue opens YouTube at that moment in one reused tab', JSON.stringify(opened));
  check((await param('t')) === String(big.cues[pick + 3].t) && (await activeCue()) === pick + 3, 'the blocked-embed click still updates the URL and highlight');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blockedId });

  const deep = Math.floor(big.cues.length * 0.45);
  await go(`?view=talk&v=${big.video}&t=${big.cues[deep].t}`, '#full .cue.on');
  await sleep(300);
  check((await activeCue()) === deep && await inBox(deep), 'opening ?t= highlights and shows that cue', `active ${await activeCue()} expected ${deep}`);
  check(await evaluate(`!document.querySelector('.overview').open`), 'a link into a moment folds 这场讲了什么 so the player sits higher');

  await go(`?s=${session}`, '#dlg[open]');
  check((await text('#dlg .rec-note.rec-has strong')) === '已有录像' && (await text('#dlg .dlg-head .rec')) === '已有录像', 'a talk session dialog says 已有录像 instead of the guess');
  check((await text('#dlg .rec-note .btn.primary')) === '看录像 + 中英字幕' && (await evaluate(`new URL(document.querySelector('#dlg .rec-note .btn.primary').href).searchParams.get('v')`)) === big.video, 'dialog offers 看录像 + 中英字幕 to the talk page');
  await shot('desktop-16-dialog-talk');
  await click('#dlg .rec-note .btn.primary');
  await waitFor(`document.querySelector('#full .cue')`, 'talk page from dialog');
  check(!(await evaluate(`document.querySelector('#dlg').open`)) && (await param('view')) === 'talk', 'the dialog button opens the talk page and closes the dialog');

  expected404 = ['data/talks/no-such-video.json'];
  await go('?view=talk&v=no-such-video', '.empty-state');
  check((await text('.empty-state h2')) === '这场录像的字幕暂时无法载入', 'a missing talk file shows an empty state');

  await scheme('dark');
  await go(`?view=talk&v=${big.video}&t=${big.cues[deep].t}`, '#full .cue.on');
  await shot('desktop-17-talk-dark');
  await scheme('light');

  await viewport(390, 844, true);
  await go('?view=talks', '.talk-card');
  check(await evaluate(`(() => { const n = document.querySelector('#nav'); return n.scrollWidth <= n.clientWidth; })()`), 'every nav entry fits on a 390px phone, list badge included', `badge ${await text('#list-badge')}`);
  check(await evaluate('document.documentElement.scrollWidth <= 390'), 'no horizontal overflow on talks view at 390px', String(await evaluate('document.documentElement.scrollWidth')));
  await shot('mobile-7-talks');
  await go(`?view=talks&q=${encodeURIComponent(zhTerm)}`, '#hits .cue');
  check(await evaluate('document.documentElement.scrollWidth <= 390'), 'no horizontal overflow on talk search at 390px');
  await shot('mobile-8-talks-search');
  await go(`?view=talk&v=${big.video}`, '#full .cue');
  check(await evaluate('document.documentElement.scrollWidth <= 390'), 'no horizontal overflow on talk page at 390px', String(await evaluate('document.documentElement.scrollWidth')));
  check(await vis('.tab-script') && await vis('#full'), 'mobile shows transcript as a tab');
  check(!(await vis('#now')) && await vis('.tl') && await vis('#fs'), 'mobile keeps the caption out of the sticky header but shows the timeline and 全屏看');
  console.log(`  mobile sticky header: ${(await rect('.talk-stick')).height.toFixed(0)} px (player ${(await rect('#player')).height.toFixed(0)} px)`);
  await realClick('#fs');
  await waitFor(`document.fullscreenElement?.id === 'talk-stage'`, 'mobile fullscreen', 3000).catch(() => {});
  await sleep(300);
  check(await evaluate(`document.fullscreenElement?.id === 'talk-stage'`) && await vis('#now') && (await evaluate(`document.querySelector('#now').innerText.trim().length`)) > 0, 'on a phone, 全屏看 shows the bilingual caption the sticky header hides');
  await shot('mobile-13-fullscreen');
  await evaluate('document.exitFullscreen()');
  await sleep(300);
  await evaluate('scrollTo(0, 0)');
  await shot('mobile-9-talk');
  await evaluate('scrollTo(0, 3000)');
  await sleep(200);
  const stuck = await evaluate(`(() => { const p = document.querySelector('#player').getBoundingClientRect(); const h = document.querySelector('.top').getBoundingClientRect(); return Math.abs(p.top - h.bottom) < 2 && p.width >= 389; })()`);
  check(stuck, 'mobile player stays stuck under the header while scrolling the transcript');
  await shot('mobile-10-talk-scrolled');
  await click('[data-tab-btn="chapters"]');
  check(await vis('.p-chapters') && !(await vis('#full')) && await evaluate(`Math.abs(document.querySelector('.p-chapters').getBoundingClientRect().top - document.querySelector('.talk-stick').getBoundingClientRect().bottom) < 2`), 'mobile 章节 tab replaces the transcript and opens at its top');
  await shot('mobile-11-talk-chapters');
  await click('.chaps li:nth-child(3) a');
  await sleep(300);
  check(await vis('#full') && (await activeCue()) === big.chapters[2].cue, 'tapping a chapter on mobile jumps and returns to the transcript');
  await click('[data-tab-btn="launches"]');
  check(await evaluate('document.documentElement.scrollWidth <= 390'), 'no horizontal overflow on mobile launches tab');
  await shot('mobile-12-talk-launches');
  await layoutChecks('mobile', 14);
}

async function recordingChecks() {
  const recs = (await getJson('data/recordings.json'))?.recordings ?? [];
  const talkSessions = ((await getJson('data/talks.json'))?.talks ?? []).map((t) => t.session);
  const { sessions } = await getJson('data/sessions.json');
  const recorded = new Set([...recs.map((r) => r.session), ...talkSessions]);
  if (!recs.length) { console.log('  no data/recordings.json served: skipping recording checks'); return; }
  const watch = (v) => `https://www.youtube.com/watch?v=${v}`;
  const pickRec = recs.find((r) => r.match === 'exact' && !talkSessions.includes(r.session));
  const unrec = sessions.find((s) => s.type === 'Breakout session' && !recorded.has(s.id));
  console.log(`  recordings: ${recs.length} in data, ${recorded.size} recorded sessions; probe ${pickRec.session} -> ${pickRec.video}, unrecorded ${unrec.id}`);

  await go(`?s=${pickRec.session}`, '#dlg[open]');
  const btn = await evaluate(`(() => { const a = document.querySelector('#dlg .rec-note.rec-has .btn.primary'); return a && { text: a.textContent.trim(), href: a.href, target: a.target }; })()`);
  check(btn?.text === '看录像' && btn.href === watch(pickRec.video) && btn.target === '_blank' && (await text('#dlg .dlg-head .rec')) === '已有录像',
    'a matched session dialog says 已有录像 and offers 看录像 to its YouTube video', JSON.stringify(btn));
  check(!(await evaluate(`document.querySelector('#dlg a[href*="search_query"]')`)), 'a matched session no longer offers the YouTube search');
  await shot('desktop-21-dialog-recording');
  await evaluate(`document.querySelector('#dlg').close()`);

  await go(`?s=${unrec.id}`, '#dlg[open]');
  check((await evaluate(`document.querySelector('#dlg .rec-note a.btn').href`)).includes(`search_query=AWS+re%3AInvent+2026+${unrec.id}`) && (await text('#dlg .dlg-head .rec')) === '往年惯例: 通常有录像',
    'an unrecorded breakout keeps the YouTube search link and the guessed tier', unrec.id);
  await evaluate(`document.querySelector('#dlg').close()`);

  await go('?view=search&rec=has', '#count strong');
  check((await count()) === recorded.size && await evaluate(`document.querySelector('input[data-facet="rec"][value="has"]').checked`),
    'the 已有录像 filter in the URL returns exactly the recorded sessions', `${await count()} shown, ${recorded.size} expected`);
  const ids = await evaluate(`(async () => { while (!document.querySelector('#results .more').hidden) { document.querySelector('#results .more').click(); await new Promise(r => setTimeout(r)); } return [...document.querySelectorAll('#results .card')].map(c => c.dataset.id); })()`);
  check(ids.length === recorded.size && ids.every((id) => recorded.has(id)), 'every listed card under 已有录像 is a recorded session', `${ids.length} cards`);
  const cardLink = await evaluate(`(() => { const a = document.querySelector('#results .card[data-id="${pickRec.session}"] .card-foot .yt'); return a && { text: a.textContent.trim(), href: a.href }; })()`);
  check(cardLink?.text === '看录像' && cardLink.href === watch(pickRec.video), 'a recorded card links 看录像 to its video', JSON.stringify(cardLink));
  await evaluate('scrollTo(0, 0)');
  await shot('desktop-22-search-recorded');
  await click('input[data-facet="rec"][value="has"]');
  await sleep(50);
  check((await count()) === sessions.length && (await param('rec')) === null, 'unchecking 已有录像 clears it from the URL', `${await count()}`);
  await click('input[data-facet="rec"][value="has"]');
  await sleep(50);
  const url = await evaluate('location.search');
  check((await param('rec')) === 'has' && (await count()) === recorded.size, 'checking 已有录像 writes rec=has to the URL', url);
  await go(url, '#count strong');
  check((await count()) === recorded.size, 'reloading the 已有录像 URL restores the same results');

  await go('', '.tile');
  const stat = await evaluate(`(() => { const d = [...document.querySelectorAll('.stats > div')].find(x => x.querySelector('dt').textContent === '已有录像'); const a = d?.querySelector('dd a'); return a && { n: Number(a.textContent), rec: new URL(a.href).searchParams.get('rec') }; })()`);
  check(stat?.n === recorded.size && stat.rec === 'has', 'the map counts recorded sessions and links them to the 已有录像 search', JSON.stringify(stat));

  await go('?view=foryou', '#pf');
  await click('[data-preset="0"]');
  await waitFor(`document.querySelector('#rec-list .card')`, 'recommendations');
  await click('#hide-watched');
  const allRecs = Number((await text('#recs h2')).match(/\d+/)[0]);
  await click('#only-recorded');
  await sleep(100);
  const label = Number((await text('label:has(#only-recorded)')).match(/\((\d+)\)/)[1]);
  const shownRecs = Number((await text('#recs h2')).match(/\d+/)[0]);
  const recCards = await evaluate(`(async () => { while (!document.querySelector('#rec-list .more').hidden) { document.querySelector('#rec-list .more').click(); await new Promise(r => setTimeout(r)); } return [...document.querySelectorAll('#rec-list .card')].map(c => c.dataset.id); })()`);
  check(shownRecs > 0 && shownRecs === label && shownRecs < allRecs && recCards.length === shownRecs && recCards.every((id) => recorded.has(id)),
    '为你推荐 只看已有录像 keeps only recorded recommendations', `${shownRecs} of ${allRecs}, label ${label}, ${recCards.length} cards`);
  await evaluate('scrollTo(0, 0)');
  await shot('desktop-23-foryou-recorded');
  await click('#only-recorded');
  await click('#hide-watched');

  await go('?view=learn&a=topic%3AArtificial%20Intelligence', '.stage');
  const fullPath = await evaluate(`document.querySelectorAll('.stage .stage-items .card').length`);
  await click('[data-rec="has"]');
  await waitFor(`new URLSearchParams(location.search).get('rec') === 'has' && document.querySelector('.stage')`, 'recorded path');
  await evaluate(`(async () => { for (const b of document.querySelectorAll('[data-expand]')) b.click(); for (const l of document.querySelectorAll('.stage-items')) while (l.querySelector('.more') && !l.querySelector('.more').hidden) { l.querySelector('.more').click(); await new Promise(r => setTimeout(r)); } })()`);
  const pathIds = await evaluate(`[...document.querySelectorAll('.stage-items .card')].map(c => c.dataset.id)`);
  const lede = await text('.page-head .lede');
  check(pathIds.length > 0 && pathIds.every((id) => recorded.has(id)) && lede.startsWith(`共 ${pathIds.length} 场`) && await evaluate(`document.querySelector('[data-rec="has"]').getAttribute('aria-pressed') === 'true'`),
    '学习路径 只看已有录像 lists only recorded sessions and marks the toggle', `${pathIds.length} sessions; ${lede.slice(0, 40)}`);
  await evaluate(`window.__blobs = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return o(b); }; HTMLAnchorElement.prototype.click = function () { window.__dl = this.download; };`);
  await click('[data-export="download"]');
  const md = await evaluate(`window.__blobs[0].text()`);
  const line = md.split('\n').find((l) => l.includes(`**${pathIds[0]}**`));
  const vid = recs.find((r) => r.session === pathIds[0])?.video;
  check(!!vid && line?.includes(`[看录像](${watch(vid)})`) && !md.includes('search_query'), 'the recorded path exports Markdown with real video links', line);
  writeFileSync(join(SHOTS, 'export-ai-recorded-path.md'), md);
  await evaluate('scrollTo(0, 0)');
  await shot('desktop-24-learn-recorded');
  await go('?view=learn&a=topic%3AArtificial%20Intelligence&rec=has', '.stage');
  await click('[data-rec="has"]');
  await waitFor(`new URLSearchParams(location.search).get('rec') === null && document.querySelector('.stage')`, 'full path again');
  check(await evaluate(`document.querySelectorAll('.stage .stage-items .card').length`) === fullPath, 'clicking 只看已有录像 again restores the full path');
}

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
  const recOrder = await evaluate(`[...document.querySelectorAll('.stage')].every(st => { const r = [...st.querySelectorAll('.stage-items > .card')].filter(c => !c.querySelector('.pill')?.textContent.includes('主题演讲')).map(c => ['rec-has','rec-likely','rec-unsure','rec-unlikely'].findIndex(k => c.querySelector('.rec').classList.contains(k))); return r.every((v,i) => i === 0 || v >= r[i-1]); })`);
  check(recOrder, 'within each stage, recorded sessions come first, then likely-recorded formats');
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

  await click('#results .card:not(:has(.rec-has)) [data-open]');
  await waitFor(`document.querySelector('#dlg').open`, 'dialog');
  const yt = await evaluate(`document.querySelector('#dlg .rec-note a').href`);
  check(/^https:\/\/www\.youtube\.com\/results\?search_query=AWS\+re%3AInvent\+2026\+[A-Z0-9-]+$/.test(yt), 'an unrecorded session links to a YouTube search, not a video', yt);
  check((await evaluate('location.search')).includes('s='), 'open session is in the URL');
  await shot('desktop-6-detail');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(200);
  check(!(await evaluate(`document.querySelector('#dlg').open`)) && !(await evaluate('location.search')).includes('s='), 'Escape closes the dialog and clears it from the URL');
  await go('?s=KEY003-OF10', '#dlg[open]');
  check((await text('#dlg-title')) === 'Data & AI Keynote' && await evaluate(`[...document.querySelectorAll('#dlg .slots .pill')].some(p => p.textContent === '分流场')`), 'a mirror code opens its source session with overflow slots folded in');

  await recordingChecks();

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
  await talkChecks();
} catch (e) {
  check(false, 'driver error', e.message);
}

if (noise.length) console.log(`  filtered (third-party or expected): ${noise.length}\n    ${[...new Set(noise)].join('\n    ')}`);
check(problems.length === 0, 'no console errors or exceptions', problems.join(' || '));
ws.close();
chrome.kill();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
