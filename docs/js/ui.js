import { TYPES, REC, TAG_ZH, levelLabel, youtubeSearch, FACET, anchorKey, dayLabel } from './domain.js';
import { store, STATUS } from './store.js';
import { ytWatch } from './talks.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function href(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '' || v === false) continue;
    for (const x of Array.isArray(v) ? v : [v]) u.append(k, x);
  }
  const s = u.toString();
  return s ? `?${s}` : './';
}

export const anchorHref = (view, a) => href({ view, a: anchorKey(a) });

export function statusButtons(id) {
  const cur = store.status(id);
  return `<div class="status" data-status-for="${esc(id)}">${Object.entries(STATUS).map(([k, v]) =>
    `<button type="button" class="st st-${k}" data-act="${k}" data-id="${esc(id)}" aria-pressed="${cur === k}">${cur === k ? '✓ ' : ''}${v.label}</button>`).join('')}</div>`;
}

export function refreshStatus(root, id) {
  for (const el of root.querySelectorAll(id ? `[data-status-for="${CSS.escape(id)}"]` : '[data-status-for]')) {
    el.outerHTML = statusButtons(el.dataset.statusFor);
  }
}

const talkHref = (s) => href({ view: 'talk', v: s.talk.video });

export const recBadge = (s) => (s.rec === 'has'
  ? `<span class="rec rec-has" title="${s.talk ? '官方录像已发布，有中英对照字幕' : 'AWS Events 频道已发布录像'}">${REC.has.label}</span>`
  : `<span class="rec rec-${s.rec}" title="依据往年 AWS 发布录像的惯例推断，并非官方信息">${REC[s.rec].label}</span>`);

export function metaLine(s) {
  return `<span class="code">${esc(s.id)}</span>
    <span class="pill">${esc(TYPES[s.type]?.zh ?? s.type)}</span>
    <span class="pill lvl lvl-${s.level ?? 'x'}">${esc(levelLabel(s.level))}</span>
    ${recBadge(s)}
    ${s.isNew ? '<span class="pill new">新发布</span>' : ''}
    ${s.sponsored ? '<span class="pill muted">赞助</span>' : ''}`;
}

export function card(s, { reasons, rank, abstract = true, compact = false } = {}) {
  return `<article class="card" data-id="${esc(s.id)}">
    ${rank ? `<div class="rank" aria-hidden="true">${rank}</div>` : ''}
    <div class="card-body">
      <div class="meta">${metaLine(s)}</div>
      <h3 class="title"><a href="${href({ s: s.id })}" data-open="${esc(s.id)}">${esc(s.title)}</a></h3>
      ${abstract ? `<p class="abstract${compact ? ' one' : ''}">${esc(s.abstract)}</p>` : ''}
      ${reasons?.length ? `<ul class="reasons" aria-label="推荐理由">${reasons.map((r) => `<li class="why why-${r.kind}">${esc(r.text)}</li>`).join('')}</ul>` : ''}
      <div class="card-foot">
        ${statusButtons(s.id)}
        ${s.talk ? `<a class="yt" href="${talkHref(s)}">看录像 + 中英字幕</a>`
          : s.video ? `<a class="yt" href="${ytWatch(s.video.id)}" target="_blank" rel="noopener">看录像</a>`
          : `<a class="yt" href="${youtubeSearch(s.id)}" target="_blank" rel="noopener">在 YouTube 搜索录像</a>`}
      </div>
    </div>
  </article>`;
}

export function bars(rows, { max, link, focus }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.count));
  return `<ul class="bars">${rows.map((r) => `<li>
    <a href="${link(r)}"${focus ? ` data-focus="${esc(focus(r))}"` : ''} class="bar-row" title="${esc(r.title ?? r.label)}: ${r.count} 场">
      <span class="bar-label">${esc(r.label)}${r.en ? `<small>${esc(r.en)}</small>` : ''}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${Math.max(1.5, (100 * r.count) / top).toFixed(1)}%"></span></span>
      <span class="bar-val">${r.count}${r.isNew ? `<small class="new-dot">${r.isNew} 新</small>` : ''}</span>
    </a></li>`).join('')}</ul>`;
}

const vegasNow = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  .format(new Date()).replace(' ', 'T');

const copyLabel = (code) => (/-OF\d+$/.test(code) ? '分流场' : /-SC\d+$/.test(code) ? '同步转播' : undefined);

function slotRow(x, now, label) {
  const past = x.end < now;
  return `<li class="${past ? 'past' : ''}"><span class="when">${esc(dayLabel(x.start.slice(0, 10)))} ${x.start.slice(11)} 到 ${x.end.slice(11)}</span>
    <span class="where">${esc(x.room || x.venue)}</span>${label ? `<span class="pill muted">${label}</span>` : ''}${past ? '<span class="pill muted">已结束</span>' : ''}</li>`;
}

const chipLinks = (facet, values) => values.map((v) =>
  `<a class="chip" href="${anchorHref('learn', { facet, value: v })}" title="为「${esc(v)}」生成学习路径">${esc(FACET[facet].display(v))}</a>`).join('');

export function detail(s) {
  const now = vegasNow();
  return `<header class="dlg-head">
      <div class="meta">${metaLine(s)}</div>
      <h2 id="dlg-title" tabindex="-1">${esc(s.title)}</h2>
    </header>
    <div class="dlg-body">
      <p class="abstract-full">${esc(s.abstract)}</p>
      ${s.talk ? `<section class="rec-note rec-has">
        <strong>已有录像</strong>
        <p>官方录像已发布。我们整理了 ${s.talk.cues.toLocaleString('zh-CN')} 句中英对照字幕，还有章节和发布清单，点任意一句就从那一刻开始播放。</p>
        <div class="btns"><a class="btn primary" href="${talkHref(s)}">看录像 + 中英字幕</a><a class="btn ghost" href="${ytWatch(s.talk.video)}" target="_blank" rel="noopener">在 YouTube 打开</a></div>
      </section>` : s.video ? `<section class="rec-note rec-has">
        <strong>已有录像</strong>
        <p>AWS Events 频道已发布这场的录像${s.video.duration ? `，时长 ${Math.round(s.video.duration / 60)} 分钟` : ''}。${s.video.match === 'fuzzy' ? `录像标题「${esc(s.video.title)}」与目录略有不同，是按标题相近匹配的。` : ''}</p>
        <a class="btn primary" href="${ytWatch(s.video.id)}" target="_blank" rel="noopener">看录像</a>
      </section>` : `<section class="rec-note rec-${s.rec}">
        <strong>${REC[s.rec].label}</strong>
        <p>这是依据往年 AWS 在 YouTube (AWS Events 频道) 发布录像的惯例做出的推断，不是官方信息。录像标题通常包含场次代码 ${esc(s.id)}。</p>
        <a class="btn" href="${youtubeSearch(s.id)}" target="_blank" rel="noopener">在 YouTube 搜索 ${esc(s.id)}</a>
      </section>`}
      ${s.speakers.length ? `<h3>讲者</h3><ul class="speakers">${s.speakers.map((p) => `<li><strong>${esc(p.name)}</strong> <span>${esc([p.title, p.company].filter(Boolean).join(', '))}</span></li>`).join('')}</ul>` : '<p class="muted">未列出讲者。</p>'}
      <h3>场次 (拉斯维加斯时间)</h3>
      <ul class="slots">${s.slots.map((x) => slotRow(x, now, copyLabel(x.code))).join('')}</ul>
      ${s.topics.length || s.areas.length || s.services.length ? `<h3>按此生成学习路径</h3><div class="chips">${chipLinks('topic', s.topics)}${chipLinks('area', s.areas)}${chipLinks('service', s.services)}</div>` : ''}
      ${s.tags.length ? `<p class="muted tags">标签: ${s.tags.map((t) => esc(TAG_ZH[t] ?? t)).join(' · ')}</p>` : ''}
    </div>
    <footer class="dlg-foot">${statusButtons(s.id)}<button type="button" class="btn ghost" data-close>关闭</button></footer>`;
}

export function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

export function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 2200);
}

export function pagedList(container, items, renderItem, { page = 30, empty = '没有结果' } = {}) {
  container.innerHTML = '';
  if (!items.length) { container.innerHTML = `<p class="empty">${empty}</p>`; return; }
  let shown = 0;
  const sentinel = document.createElement('div');
  sentinel.className = 'sentinel';
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'btn ghost more';
  const next = () => {
    const slice = items.slice(shown, shown + page);
    sentinel.insertAdjacentHTML('beforebegin', slice.map(renderItem).join(''));
    shown += slice.length;
    more.textContent = `再显示 ${Math.min(page, items.length - shown)} 条 (已显示 ${shown} / ${items.length})`;
    more.hidden = shown >= items.length;
  };
  more.addEventListener('click', next);
  container.append(sentinel, more);
  next();
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && shown < items.length) next(); }, { rootMargin: '600px' });
  io.observe(sentinel);
  container._io?.disconnect();
  container._io = io;
}
