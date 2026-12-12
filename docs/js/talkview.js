import { esc, href, pagedList, toast, anchorHref } from './ui.js';
import { store } from './store.js';
import { shortService, TYPES } from './domain.js';
import { MODES, KINDS, loadTalk, loadTalks, isQuery, searchTalk, cueAt, chapterAt, fmtTime, ytWatch } from './talks.js';
import { createPlayer } from './player.js';

const $ = (sel, root) => root.querySelector(sel);
const POLL_MS = 250;
const YT_TAB = 'reinvent2026-youtube';
const HOLD_MS = 5000;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);
const CAPTION_KIND = { manual: '为官方上传', auto: '为 YouTube 自动生成', pasted: '复制自 YouTube 字幕面板' };
const TABS = { script: '字幕', chapters: '章节', launches: '发布了什么', keywords: '关键词' };
const SAVE_MS = 5000;
const RESUME_MIN = 15;
const RESUME_TAIL = 30;
const WATCHED_AT = 0.9;
// script: whether the transcript is on screen. opens: the tab the page starts on and a switch into the layout selects.
const LAYOUTS = {
  video: { label: '专注视频', script: false, opens: 'chapters' },
  balanced: { label: '均衡', script: true, opens: 'script' },
  script: { label: '专注字幕', script: true, opens: 'script' },
};
const FS_LABEL = { off: '全屏看 (带双语字幕)', on: '退出全屏' };
const narrow = matchMedia('(max-width: 860px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const talkHref = (video, t) => href({ view: 'talk', v: video, t });
const modeOf = () => (MODES[store.talkMode] ? store.talkMode : 'both');
const layoutOf = () => (LAYOUTS[store.talkLayout] ? store.talkLayout : 'balanced');
const plural = (n, unit) => `${n.toLocaleString('zh-CN')} ${unit}`;

function marker(terms) {
  const parts = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!parts.length) return esc;
  const re = new RegExp(`(${parts.join('|')})`, 'gi');
  return (text) => text.split(re).map((p, i) => (i % 2 ? `<mark>${esc(p)}</mark>` : esc(p))).join('');
}

function cueRow(talk, i, mark = esc, label = '') {
  const c = talk.cues[i];
  return `<div class="cue" data-i="${i}">
    <a class="cue-a" href="${talkHref(talk.video, c.t)}" data-cue="${i}">${label}<span class="cue-t">${fmtTime(c.t)}</span><span class="cue-x"><span class="en" lang="en">${mark(c.en)}</span><span class="zh">${mark(c.zh)}</span></span></a>${c.en0 ? `
    <button type="button" class="cue-fix" aria-expanded="false" title="英文字幕里的产品名已按官方写法校正，点开看原字幕">已校正</button>
    <p class="cue-orig" lang="en" hidden>原字幕：${esc(c.en0)}</p>` : ''}</div>`;
}

function toggleOrig(e) {
  const b = e.target.closest('.cue-fix');
  if (!b) return false;
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  b.nextElementSibling.hidden = !open;
  return true;
}

// Timeline links skip the tab order: the chapter and launch panels hold the same links.
function stageHtml(talk) {
  const { cues, chapters, launches, duration } = talk;
  const pct = (t) => `${((100 * t) / duration).toFixed(3)}%`;
  const link = (cls, cue, tip, style, attrs = '') =>
    `<a class="${cls}" href="${talkHref(talk.video, cues[cue].t)}" data-cue="${cue}" ${attrs} style="${style}" title="${esc(tip)}" aria-label="${esc(tip)}" tabindex="-1"></a>`;
  const segs = chapters.map((c, k) => {
    const t0 = cues[c.cue].t, t1 = chapters[k + 1] ? cues[chapters[k + 1].cue].t : duration;
    return link('tl-seg', c.cue, `${fmtTime(t0)} ${c.title}`, `left:${pct(t0)};width:${pct(t1 - t0)}`, `data-ch="${k}"`);
  });
  const dots = launches.map((l) => link('tl-dot', l.cue, `${fmtTime(cues[l.cue].t)} ${l.zh || l.name}`, `left:${pct(cues[l.cue].t)}`));
  return `<div class="talk-stage" id="talk-stage" data-mode="${modeOf()}">
    <div class="player" id="player" data-state="loading"><div id="yt"></div></div>
    <div class="tl-bar"><div class="tl">${segs.join('')}${dots.join('')}<span class="tl-head" id="tl-head"></span></div>
      <button type="button" class="btn ghost fs-btn" id="fs"${document.fullscreenEnabled ? '' : ' hidden'}>${FS_LABEL.off}</button></div>
    <p class="now" id="now"><span class="now-zh"></span><span class="now-en" lang="en"></span></p>
  </div>`;
}

const kwChip = (k, cls = '') =>
  `<a class="chip kw kw-${k.kind} ${cls}" href="${href({ view: 'talks', kw: k.en })}">${esc(k.zh)}${k.zh !== k.en ? ` <small>${esc(k.en)}</small>` : ''} <small>${k.count}</small></a>`;

const titleKey = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const sameTitle = (a, b) => titleKey(a) === titleKey(b);

// Sections follow the catalog's type order, so keynotes come first however many breakouts are added.
function talkGroups(index, catalog) {
  const typeOf = (t) => catalog.byId.get(t.session)?.type;
  const groups = Object.keys(TYPES).map((type) => ({ label: TYPES[type].zh, talks: index.talks.filter((t) => typeOf(t) === type) }));
  groups.push({ label: '其他', talks: index.talks.filter((t) => !TYPES[typeOf(t)]) });
  return groups.filter((g) => g.talks.length);
}

function talkCard(t, catalog) {
  const s = catalog.byId.get(t.session);
  const pos = store.position(t.video);
  return `<article class="card talk-card"><div class="card-body">
    <div class="meta"><span class="code">${esc(t.session)}</span><span class="pill">${fmtTime(t.duration)}</span><span class="pill">${plural(t.cues, '句字幕')}</span></div>
    <h3 class="title"><a href="${talkHref(t.video)}">${esc(t.title)}</a></h3>
    ${s ? `<p class="muted small">${[sameTitle(s.title, t.title) ? '' : esc(s.title), esc(s.speakers.slice(0, 2).map((p) => p.name).join('、'))].filter(Boolean).join(' · ')}</p>` : ''}
    <div class="chips">${t.keywords.slice(0, 6).map((k) => kwChip(k)).join('')}</div>
    <div class="card-foot"><a class="btn primary" href="${talkHref(t.video)}">看录像 + 中英字幕</a>${pos ? `<a class="btn" href="${talkHref(t.video, pos)}">继续观看 ${fmtTime(pos)}</a>` : ''}${s ? `<a class="yt" href="${href({ s: s.id })}" data-open="${esc(s.id)}">场次详情</a>` : ''}</div>
  </div></article>`;
}

export function renderTalks(root, catalog, params, nav) {
  const index = catalog.talks;
  if (!index) {
    root.innerHTML = `<section class="page-head"><h1>录像字幕</h1></section>
      <div class="empty-state"><h2>录像整理中</h2><p>官方录像的中英字幕、章节和发布清单整理好后会出现在这里。现在可以先去 <a href="${href({ view: 'search', type: 'Keynote' })}">搜索</a> 看看主题演讲的场次信息。</p></div>`;
    return {};
  }
  const total = index.talks.reduce((n, t) => n + t.cues, 0);
  let q = params.get('q') ?? '';
  let kind = null;
  let seq = 0;
  root.innerHTML = `<section class="page-head"><h1>录像字幕</h1>
      <p class="lede">已整理 ${index.talks.length} 场官方录像，共 ${plural(total, '句')}中英对照字幕。搜索任意一句话，点一下就从那一刻开始播放。</p></section>
    <div class="searchbar talks-search"><input type="search" id="tq" value="${esc(q)}" placeholder="搜索所有录像的字幕 (中英文均可)" aria-label="搜索所有录像的字幕" autocomplete="off"></div>
    <div id="talks-body" class="cues-host" data-mode="${modeOf()}"></div>`;
  const body = $('#talks-body', root);

  function drawHome() {
    const kws = index.keywords.filter((k) => !kind || k.kind === kind).slice(0, 80);
    const max = kws[0]?.count ?? 1;
    const kinds = [...new Set(index.keywords.map((k) => k.kind))].filter((k) => KINDS[k]);
    body.innerHTML = `${talkGroups(index, catalog).map((g) => `<section class="talks-sec"><div class="sec-head"><h2>${esc(g.label)} <small class="muted">${g.talks.length} 场</small></h2></div>
        <div class="talk-grid">${g.talks.map((t) => talkCard(t, catalog)).join('')}</div></section>`).join('')}
      <section class="talks-sec"><div class="sec-head"><div><h2>关键词</h2><p class="muted">从字幕中提取。点一个关键词，列出它在所有录像中的每一次提及。</p></div>
        <div class="seg" role="group" aria-label="关键词类型">${[null, ...kinds].map((k) => `<button type="button" data-kind="${k ?? ''}" aria-pressed="${kind === k}">${k ? KINDS[k] : '全部'}</button>`).join('')}</div></div>
        <div class="kw-cloud">${kws.map((k) => kwChip(k, `kw-s${Math.max(1, Math.ceil(4 * Math.sqrt(k.count / max)))}`)).join('')}</div></section>`;
  }

  async function drawList(header, videos, rowsOf) {
    const my = ++seq;
    body.innerHTML = `${header}<p class="loading-inline"><span class="spinner" aria-hidden="true"></span> 正在载入 ${videos.length} 场录像的字幕…</p>`;
    const { talks, failed } = await loadTalks(videos);
    if (my !== seq || !root.isConnected) return;
    const items = talks.flatMap((t) => rowsOf(t).map((i) => ({ t, i })));
    const perTalk = talks.map((t) => [t, items.filter((x) => x.t === t).length]).filter(([, n]) => n);
    body.innerHTML = `${header}<p class="count" aria-live="polite">${items.length ? `在 ${perTalk.length} 场录像中找到 <strong>${items.length}</strong> 句` : ''}
        ${perTalk.length > 1 ? `<span class="muted small">${perTalk.map(([t, n]) => `${esc(t.session)} ${n}`).join(' · ')}</span>` : ''}
        ${failed ? `<span class="muted small">(${failed} 场字幕载入失败)</span>` : ''}</p>
      <div id="hits" class="cues"></div>`;
    return { items, list: $('#hits', body) };
  }

  async function drawSearch() {
    if (!isQuery(q)) { body.innerHTML = '<p class="empty">再多输入一个字母试试。中文一个字就可以搜索。</p>'; seq++; return; }
    const r = await drawList('', index.talks.map((t) => t.video), (t) => searchTalk(t, q));
    if (!r) return;
    const mark = marker([q]);
    pagedList(r.list, r.items, ({ t, i }) => cueRow(t, i, mark, `<span class="cue-talk">${esc(t.session)}</span>`), { page: 40, empty: `没有字幕包含「${esc(q)}」。` });
  }

  async function drawKeyword(en) {
    const k = index.keyword(en);
    const head = `<p class="eyebrow"><a href="${href({ view: 'talks' })}">录像字幕</a> › 关键词</p>`;
    if (!k) { body.innerHTML = `${head}<p class="empty">没有找到关键词「${esc(en)}」。</p>`; return; }
    const header = `${head}<div class="kw-head"><h2>${esc(k.zh)}${k.zh !== k.en ? ` <small>${esc(k.en)}</small>` : ''}</h2>
      <span class="pill">${esc(KINDS[k.kind] ?? k.kind)}</span><a class="link" href="${href({ view: 'talks' })}">× 返回全部关键词</a></div>`;
    const r = await drawList(header, k.videos, (t) => t.keywordOf(k.en)?.cues ?? []);
    if (!r) return;
    const mark = marker([k.en, k.zh]);
    pagedList(r.list, r.items, ({ t, i }) => cueRow(t, i, mark, `<span class="cue-talk">${esc(t.session)}</span>`), { page: 40 });
  }

  const draw = () => (q.trim() ? drawSearch() : params.get('kw') ? drawKeyword(params.get('kw')) : (seq++, drawHome()));
  $('#tq', root).addEventListener('input', (e) => {
    q = e.target.value.trim();
    params.delete('kw');
    nav.replace({ view: 'talks', q: q || null });
    draw();
  });
  body.addEventListener('click', (e) => {
    if (toggleOrig(e)) return;
    const b = e.target.closest('[data-kind]');
    if (b) { kind = b.dataset.kind || null; drawHome(); }
  });
  q = q.trim();
  draw();
  return {};
}

export function renderTalk(root, catalog, params, nav) {
  const video = params.get('v');
  const start = params.has('t') ? Math.max(0, Number(params.get('t')) || 0) : null;
  let cleanup = () => {};
  let alive = true;
  nav.onLeave(() => { alive = false; cleanup(); });
  root.innerHTML = '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span> 正在载入字幕…</div>';
  loadTalk(video).then((talk) => {
    if (!alive) return;
    if (talk) cleanup = mountTalk(root, catalog, nav, talk, start);
    else {
      root.innerHTML = `<section class="page-head compact"><p class="eyebrow"><a href="${href({ view: 'talks' })}">录像字幕</a></p><h1>字幕还没整理好</h1></section>
        <div class="empty-state"><h2>这场录像的字幕暂时无法载入</h2><p>${video ? `可以先 <a href="${ytWatch(video, start)}" target="_blank" rel="noopener">在 YouTube 观看</a>，或` : ''}回到 <a href="${href({ view: 'talks' })}">录像字幕</a> 看看其他场次。</p></div>`;
    }
  });
  return {};
}

function mountTalk(root, catalog, nav, talk, linked) {
  const s = catalog.byId.get(talk.session);
  const { cues, chapters, launches, keywords, overview = [] } = talk;
  const resumed = linked == null ? store.position(talk.video) : null;
  const start = linked ?? resumed ?? 0;
  let posT = null;
  let savedAt = 0;
  let note = resumed ? `从上次看到的 ${fmtTime(resumed)} 继续 · <a href="${talkHref(talk.video, cues[0].t)}" data-cue="0">从头播放</a>` : '';
  let watchPending = !!s && store.status(s.id) !== 'watched';
  let tab = LAYOUTS[layoutOf()].opens;
  let active = -1;
  let activeCh = -1;
  let holdUntil = 0;
  let filter = null;
  let lastT = null;
  let embed = { state: 'loading', detail: null };
  document.title = `${talk.title} · 录像字幕`;

  const counts = { script: cues.length, chapters: chapters.length, launches: launches.length, keywords: keywords.length };
  const byChapter = chapters.map((c, k) => ({ c, k, end: chapters[k + 1]?.cue ?? cues.length }));
  const sessionChip = (id) => {
    const x = catalog.byId.get(id);
    return x ? `<a class="chip" href="${href({ s: x.id })}" data-open="${esc(x.id)}" title="${esc(x.title)}"><span class="code">${esc(x.id)}</span> <span class="chip-t">${esc(x.title)}</span></a>` : '';
  };
  const groupedKw = Object.keys(KINDS).map((kind) => ({ kind, items: keywords.map((k, j) => ({ k, j })).filter((x) => x.k.kind === kind) })).filter((g) => g.items.length);

  root.innerHTML = `<section class="page-head compact talk-head">
      <p class="eyebrow"><a href="${href({ view: 'talks' })}">录像字幕</a>${s ? ` › <a href="${href({ s: s.id })}" data-open="${esc(s.id)}">${esc(s.id)} · ${esc(s.title)}</a>` : ''}</p>
      <div class="talk-title"><h1>${esc(talk.title)}</h1>
        <div class="layout-pick"><span id="layout-l">布局</span><div class="seg" role="group" aria-labelledby="layout-l">${Object.entries(LAYOUTS).map(([k, l]) =>
          `<button type="button" data-set-layout="${k}" aria-pressed="${layoutOf() === k}">${l.label}</button>`).join('')}</div></div></div>
      <p class="muted small">时长 ${fmtTime(talk.duration)} · ${plural(cues.length, '句')} · 英文字幕${CAPTION_KIND[talk.captionKind] ?? CAPTION_KIND.auto} · <a href="${ytWatch(talk.video)}" target="_blank" rel="noopener">在 YouTube 打开</a></p>
      ${overview.length ? `<details class="overview"${narrow.matches || start > 0 ? '' : ' open'}><summary>这场讲了什么 <small>${overview.length} 点</small></summary>
        <ol>${overview.map((o) => `<li><a href="${talkHref(talk.video, cues[o.cue].t)}" data-cue="${o.cue}"><span class="cue-t">${fmtTime(cues[o.cue].t)}</span><span>${esc(o.zh)}</span></a></li>`).join('')}</ol></details>` : ''}
    </section>
    <div class="talk-layout" data-tab="${tab}" data-layout="${layoutOf()}">
      <div class="talk-stick">
        <div class="talk-screen">
          ${stageHtml(talk)}
          <p class="player-msg" id="pmsg"></p>
          ${chapters.length ? `<nav class="chap-dir" aria-label="章节目录"><ol>${chapters.map((c, k) => `<li data-ch="${k}"><a href="${talkHref(talk.video, cues[c.cue].t)}" data-cue="${c.cue}"><span class="cue-t">${fmtTime(cues[c.cue].t)}</span><span>${esc(c.title)}</span></a></li>`).join('')}</ol></nav>` : ''}
        </div>
        <div class="tabs" role="tablist" aria-label="本场内容">${Object.entries(TABS).map(([k, v]) =>
          `<button type="button" role="tab" class="tab tab-${k}" data-tab-btn="${k}" aria-selected="${tab === k}">${v} <small>${counts[k]}</small></button>`).join('')}</div>
      </div>
      <div class="tab-panel p-chapters" role="tabpanel" aria-label="章节">
        ${chapters.length ? `<ol class="chaps">${chapters.map((c, k) => `<li data-ch="${k}"><a href="${talkHref(talk.video, cues[c.cue].t)}" data-cue="${c.cue}">
          <span class="cue-t">${fmtTime(cues[c.cue].t)}</span><span class="chap-x"><strong>${esc(c.title)}</strong><small lang="en">${esc(c.titleEn)}</small><span class="chap-sum">${esc(c.summary)}</span></span></a></li>`).join('')}</ol>` : '<p class="empty">这场没有章节信息。</p>'}
      </div>
      <div class="tab-panel p-launches" role="tabpanel" aria-label="发布了什么">
        ${launches.length ? `<ol class="launches">${launches.map((l) => `<li>
          <a class="cue-t" href="${talkHref(talk.video, cues[l.cue].t)}" data-cue="${l.cue}" title="跳到发布时刻">${fmtTime(cues[l.cue].t)}</a>
          <div><h3>${esc(l.name)}</h3>${l.zh && l.zh !== l.name ? `<p class="l-zh">${esc(l.zh)}</p>` : ''}<p class="l-desc">${esc(l.desc)}</p>
            ${l.services.length ? `<div class="chips">${l.services.map((v) => `<a class="chip" href="${anchorHref('learn', { facet: 'service', value: v })}" title="${esc(v)} 的学习路径">${esc(shortService(v))}</a>`).join('')}</div>` : ''}
            ${l.sessions.length ? `<p class="sub-label">相关场次</p><div class="chips">${l.sessions.map(sessionChip).join('')}</div>` : ''}</div></li>`).join('')}</ol>` : '<p class="empty">这场没有识别到新发布。</p>'}
      </div>
      <div class="tab-panel p-keywords" role="tabpanel" aria-label="关键词">
        <p class="muted small">点一个关键词，字幕只显示提到它的句子。</p>
        ${groupedKw.map((g) => `<p class="sub-label">${KINDS[g.kind]}</p><div class="chips">${g.items.map(({ k, j }) =>
          `<button type="button" class="chip kw kw-${k.kind}" data-kw="${j}" aria-pressed="false">${esc(k.zh)}${k.zh !== k.en ? ` <small>${esc(k.en)}</small>` : ''} <small>${k.cues.length}</small></button>`).join('')}</div>`).join('') || '<p class="empty">这场没有关键词。</p>'}
      </div>
      <section class="tab-panel p-script script" aria-label="字幕">
        <div class="script-bar">
          <input type="search" id="sq" placeholder="在本场字幕中搜索" aria-label="在本场字幕中搜索" autocomplete="off">
          <div class="seg" role="group" aria-label="字幕显示方式">${Object.entries(MODES).map(([k, v]) => `<button type="button" data-set-mode="${k}" aria-pressed="${modeOf() === k}">${v}</button>`).join('')}</div>
          <button type="button" class="btn ghost" id="share" title="复制一个从当前这句开始播放的链接">复制此刻链接</button>
        </div>
        <div class="script-box cues-host" id="box" data-mode="${modeOf()}">
          <div class="filter-bar" id="fbar" hidden></div>
          <div class="cues" id="results" hidden></div>
          <div class="cues" id="full">${byChapter.length ? byChapter.map(({ c, k, end }) => `<h3 class="chap-h" id="ch-${k}"><span class="cue-t">${fmtTime(cues[c.cue].t)}</span>${esc(c.title)}</h3>${
            Array.from({ length: end - c.cue }, (_, d) => cueRow(talk, c.cue + d)).join('')}`).join('') : cues.map((_, i) => cueRow(talk, i)).join('')}</div>
          <button type="button" class="btn primary follow" id="follow" hidden>回到当前</button>
        </div>
      </section>
    </div>`;

  const layout = $('.talk-layout', root);
  const box = $('#box', root);
  const full = $('#full', root);
  const results = $('#results', root);
  const fbar = $('#fbar', root);
  const followBtn = $('#follow', root);
  const stick = $('.talk-stick', root);
  const stage = $('#talk-stage', root);
  const fsBtn = $('#fs', root);
  const head = $('#tl-head', root);
  const [nowZh, nowEn] = $('#now', root).children;
  const rowEls = [...full.querySelectorAll('.cue')];
  const chapEls = chapters.map((_, k) => [...root.querySelectorAll(`[data-ch="${k}"]`)]);

  function scrollToActive(behavior = reducedMotion.matches ? 'auto' : 'smooth', pass = 0) {
    const el = rowEls[active];
    followBtn.hidden = true;
    if (!el || filter || tab !== 'script') return;
    const r = el.getBoundingClientRect();
    const [scroller, top, height] = narrow.matches
      ? [window, Math.max(0, stick.getBoundingClientRect().bottom), innerHeight]
      : [box, box.getBoundingClientRect().top, box.getBoundingClientRect().bottom];
    const delta = r.top - top - (height - top) / 3;
    // Animating a jump across hundreds of cues is slow and disorienting; only short steps glide.
    const far = pass > 0 || Math.abs(delta) > 2 * (height - top);
    if (Math.abs(delta) >= 2) scroller.scrollBy({ top: delta, behavior: far ? 'auto' : behavior });
    // Rows use content-visibility, so rows near the target get their real height a frame or two after the jump.
    if (far && pass < 4) requestAnimationFrame(() => scrollToActive('auto', pass + 1));
  }

  function setActive(i, follow = true) {
    if (i === active) return;
    rowEls[active]?.classList.remove('on');
    for (const el of results.querySelectorAll('.cue.on')) el.classList.remove('on');
    active = i;
    rowEls[i]?.classList.add('on');
    results.querySelector(`.cue[data-i="${i}"]`)?.classList.add('on');
    nowZh.textContent = cues[i].zh;
    nowEn.textContent = cues[i].en;
    head.style.left = `${(100 * cues[i].t) / talk.duration}%`;
    const k = chapterAt(talk, i);
    if (k !== activeCh) {
      chapEls[activeCh]?.forEach((el) => el.classList.remove('on'));
      chapEls[k]?.forEach((el) => el.classList.add('on'));
      activeCh = k;
    }
    if (follow && Date.now() >= holdUntil) scrollToActive();
  }

  function setTab(next) {
    tab = next;
    layout.dataset.tab = next;
    for (const b of root.querySelectorAll('[data-tab-btn]')) b.setAttribute('aria-selected', String(b.dataset.tabBtn === next));
    // Deep in a long transcript, a shorter panel would otherwise open at the page footer.
    const panelTop = layout.querySelector(`.p-${next}`).getBoundingClientRect().top;
    if (narrow.matches && panelTop < stick.getBoundingClientRect().bottom) scrollBy({ top: panelTop - stick.getBoundingClientRect().bottom });
    // While hidden the transcript stops following playback, so it reopens at the current line.
    if (next === 'script') scrollToActive('auto');
  }

  function setMode(m) {
    store.setTalkMode(m);
    box.dataset.mode = stage.dataset.mode = m;
    for (const b of root.querySelectorAll('[data-set-mode]')) b.setAttribute('aria-pressed', String(b.dataset.setMode === m));
    if (!filter) scrollToActive('auto');
  }

  // Only CSS reacts to data-layout, so the player iframe is never moved; moving it would reload YouTube.
  function setLayout(key) {
    store.setTalkLayout(key);
    layout.dataset.layout = key;
    for (const b of root.querySelectorAll('[data-set-layout]')) b.setAttribute('aria-pressed', String(b.dataset.setLayout === key));
    if (LAYOUTS[key].opens !== tab) setTab(LAYOUTS[key].opens);
    // Each layout sizes its working area to the viewport under the site header, so bring that area into view.
    scrollBy({ top: layout.getBoundingClientRect().top - document.querySelector('.top').getBoundingClientRect().bottom - (narrow.matches ? 0 : 16) });
    scrollToActive('auto');
  }

  function drawFilter() {
    const on = !!filter;
    if (on && !LAYOUTS[layout.dataset.layout].script) setLayout('balanced');
    full.hidden = on;
    results.hidden = !on;
    fbar.hidden = !on;
    for (const b of root.querySelectorAll('[data-kw]')) b.setAttribute('aria-pressed', String(filter?.kw === Number(b.dataset.kw)));
    if (!on) { results.innerHTML = ''; holdUntil = 0; requestAnimationFrame(() => scrollToActive('auto')); return; }
    followBtn.hidden = true;
    const k = keywords[filter.kw];
    fbar.innerHTML = `<span>${k
      ? `「${esc(k.zh)}」${k.zh !== k.en ? `<small>${esc(k.en)}</small>` : ''} 被提到 <strong>${filter.items.length}</strong> 次 · <a href="${href({ view: 'talks', kw: k.en })}">所有录像中的提及</a>`
      : `找到 <strong>${filter.items.length}</strong> 句包含「${esc(filter.q)}」`}</span>
      <button type="button" class="link" id="unfilter">× 返回完整字幕</button>`;
    const mark = marker(k ? [k.en, k.zh] : [filter.q]);
    pagedList(results, filter.items, (i) => cueRow(talk, i, mark), { page: 60, empty: '没有匹配的句子。' });
    results.querySelector(`.cue[data-i="${active}"]`)?.classList.add('on');
    setTab('script');
    if (narrow.matches) box.scrollIntoView({ block: 'start' }); else box.scrollTop = 0;
  }

  function play(i) {
    nav.replace({ view: 'talk', v: talk.video, t: cues[i].t });
    holdUntil = 0;
    setActive(i);
    scrollToActive();
    if (note) { note = ''; drawMsg(); }
    // YouTube's bot check inside the embed cannot see the viewer's youtube.com sign-in, but
    // youtube.com itself can, so a refused embed hands playback to one reused YouTube tab.
    if (failed()) window.open(ytWatch(talk.video, cues[i].t), YT_TAB);
    else player.seek(cues[i].t);
  }

  async function share() {
    const t = cues[Math.max(0, active)].t;
    nav.replace({ view: 'talk', v: talk.video, t });
    const url = new URL(talkHref(talk.video, t), location.href).href;
    try { await navigator.clipboard.writeText(url); toast(`已复制 ${fmtTime(t)} 处的链接`); } catch { toast('复制失败，链接已更新到地址栏'); }
  }

  root.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (toggleOrig(e)) return;
    const c = e.target.closest('[data-cue]');
    if (c) {
      e.preventDefault();
      if (tab !== 'script' && LAYOUTS[layout.dataset.layout].script) setTab('script');
      play(Number(c.dataset.cue));
      return;
    }
    const t = e.target.closest('[data-tab-btn],[data-set-mode],[data-set-layout],[data-kw],#unfilter,#follow,#share,#fs');
    if (!t) return;
    if (t.dataset.tabBtn) setTab(t.dataset.tabBtn);
    else if (t.dataset.setMode) setMode(t.dataset.setMode);
    else if (t.dataset.setLayout) setLayout(t.dataset.setLayout);
    else if (t.dataset.kw) {
      const j = Number(t.dataset.kw);
      $('#sq', root).value = '';
      filter = filter?.kw === j ? null : { kw: j, items: keywords[j].cues };
      drawFilter();
    } else if (t.id === 'unfilter') { $('#sq', root).value = ''; filter = null; drawFilter(); }
    else if (t.id === 'follow') { holdUntil = 0; scrollToActive(); }
    else if (t.id === 'share') share();
    else if (t.id === 'fs') {
      if (document.fullscreenElement) document.exitFullscreen();
      else stage.requestFullscreen().catch(() => toast('浏览器没有允许全屏'));
    }
  });
  const onFullscreen = () => { fsBtn.textContent = document.fullscreenElement === stage ? FS_LABEL.on : FS_LABEL.off; };
  document.addEventListener('fullscreenchange', onFullscreen);
  $('#sq', root).addEventListener('input', (e) => {
    const q = e.target.value.trim();
    filter = isQuery(q) ? { q, items: searchTalk(talk, q) } : null;
    drawFilter();
  });

  const onUserScroll = (e) => {
    if (filter) return;
    if (e.type === 'keydown' && (!SCROLL_KEYS.has(e.key) || e.target.matches('input, select, textarea'))) return;
    if (e.type === 'pointerdown' && e.target !== box) return;
    if (!narrow.matches && !box.contains(e.target)) return;
    holdUntil = Date.now() + HOLD_MS;
    followBtn.hidden = false;
  };
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) root.addEventListener(type, onUserScroll, { passive: true });

  const pmsg = $('#pmsg', root);
  const failed = () => embed.state === 'blocked' || embed.state === 'error';
  const playerEl = $('#player', root);
  const MSG = {
    loading: '正在载入 YouTube 播放器…',
    ready: '',
    blocked: '播放器没有载入 (可能被网络或浏览器拦截)。现在点任意一句，会在同一个 YouTube 标签页里从那一刻播放。',
    error: 'YouTube 不允许在这里内嵌播放，常见原因是它要求登录验证。如果你刚在播放器里登录，刷新页面再试。在那之前，点任意一句会在同一个 YouTube 标签页里从那一刻播放。',
  };
  const player = createPlayer($('#yt', root), {
    video: talk.video, start, autoplay: linked > 0 && navigator.userActivation?.hasBeenActive,
    onState: (state, detail) => {
      embed = { state, detail };
      if (state === 'ready') lastT = player.time();
      playerEl.dataset.state = state;
      drawMsg();
    },
  });
  // A failure message wins over the resume note: it explains why clicks now open YouTube.
  function drawMsg() {
    const { state, detail } = embed;
    pmsg.innerHTML = failed() || !note ? esc(MSG[state] + (detail ? ` (错误 ${detail})` : '')) : note;
    pmsg.hidden = !pmsg.innerHTML;
  }
  drawMsg();

  // Only resumable positions are kept, so starting over or finishing forgets the video.
  const savePosition = () => {
    if (posT != null) store.setPosition(talk.video, posT > RESUME_MIN && posT < talk.duration - RESUME_TAIL ? posT : null);
    savedAt = Date.now();
  };
  addEventListener('pagehide', savePosition);

  const timer = setInterval(() => {
    const t = player.time();
    // A paused or not-yet-started player keeps reporting the same time; only movement moves the highlight.
    if (t == null || t === lastT || document.hidden) return;
    lastT = posT = t;
    setActive(cueAt(talk, t));
    if (Date.now() - savedAt >= SAVE_MS) savePosition();
    if (note && Math.abs(t - start) > 10) { note = ''; drawMsg(); }
    // store.act toggles, so marking twice would unmark; check the stored status again right before.
    if (watchPending && t >= WATCHED_AT * talk.duration) {
      watchPending = false;
      if (store.status(s.id) !== 'watched') { store.act(s.id, 'watched'); toast('已在「我的清单」里把这场标为已看'); }
    }
  }, POLL_MS);

  setActive(cueAt(talk, start), false);
  if (start > 0) requestAnimationFrame(() => scrollToActive('auto'));

  return () => {
    clearInterval(timer);
    savePosition();
    removeEventListener('pagehide', savePosition);
    document.removeEventListener('fullscreenchange', onFullscreen);
    player.destroy();
  };
}
