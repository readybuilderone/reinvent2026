import { FACET, TOPICS, REC, LEVELS, anchorKey, parseAnchor, anchorLabel, shortService } from './domain.js';
import { countBy, matchesAnchor } from './catalog.js';
import { esc, href, anchorHref, bars, card } from './ui.js';

const statsCache = new Map();

export function anchorStats(catalog, anchor) {
  const key = anchorKey(anchor);
  if (statsCache.has(key)) return statsCache.get(key);
  const sessions = catalog.sessions.filter((s) => matchesAnchor(s, anchor));
  const rowsOf = (facet) => countBy(sessions, FACET[facet].values)
    .filter(([v]) => !(facet === anchor.facet && v === anchor.value))
    .map(([v, count]) => ({
      anchor: { facet, value: v }, count, label: FACET[facet].display(v),
      en: facet === 'service' ? null : v !== FACET[facet].display(v) ? v : null, title: v,
      isNew: sessions.filter((s) => s.isNew && FACET[facet].values(s).includes(v)).length,
    }));
  const st = {
    anchor, sessions, count: sessions.length,
    newSessions: sessions.filter((s) => s.isNew),
    recorded: sessions.filter((s) => s.rec === 'has').length,
    levels: Object.keys(LEVELS).map((l) => ({ label: `${l}`, en: LEVELS[l].zh, count: sessions.filter((s) => String(s.level) === l).length, level: l })),
    rowsOf,
  };
  statsCache.set(key, st);
  return st;
}

function squarify(values, W, H) {
  const total = values.reduce((a, b) => a + b, 0);
  const areas = values.map((v) => (v * W * H) / total);
  const rects = [];
  let x = 0, y = 0, w = W, h = H, row = [];
  const worst = (r, side) => {
    const s = r.reduce((a, b) => a + b, 0);
    return Math.max((side * side * Math.max(...r)) / (s * s), (s * s) / (side * side * Math.min(...r)));
  };
  const flush = () => {
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const cw = s / h; let cy = y;
      for (const a of row) { rects.push({ x, y: cy, w: cw, h: a / cw }); cy += a / cw; }
      x += cw; w -= cw;
    } else {
      const rh = s / w; let cx = x;
      for (const a of row) { rects.push({ x: cx, y, w: a / rh, h: rh }); cx += a / rh; }
      y += rh; h -= rh;
    }
    row = [];
  };
  for (let i = 0; i < areas.length;) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, areas[i]], side) <= worst(row, side)) row.push(areas[i++]);
    else flush();
  }
  if (row.length) flush();
  return rects;
}

const TILE_STEPS = 4;

const LINE = 17;
const HEAD = { xl: 112, lg: 78 };

function tileDetail(t, r, size) {
  if (!HEAD[size]) return '';
  const cap = Math.floor((r.h - HEAD[size]) / LINE);
  if (r.w > 210 && cap >= 6) {
    const n = Math.min(6, Math.floor((cap - 2) / 2));
    const list = (k, rows) => `<span class="t-k">${k}</span>${rows.slice(0, n).map((a) => `<span class="t-li">${esc(a.label)} <small>${a.count}</small></span>`).join('')}`;
    return `<span class="t-lists">${list('热门方向', t.areas)}${list('热门服务', t.services)}</span>`;
  }
  const line = (k, rows) => `<span class="t-sub"><span class="t-k">${k}</span> ${rows.slice(0, 3).map((a) => esc(a.label)).join(' · ')}</span>`;
  return (cap >= 1 ? line('方向', t.areas) : '') + (cap >= 2 ? line('服务', t.services) : '');
}

function tile(t, r, max, selected) {
  const size = r.w > 200 && r.h > 150 ? 'xl' : r.w > 120 && r.h > 92 ? 'lg' : r.w > 80 && r.h > 56 ? 'md' : 'sm';
  const step = Math.min(TILE_STEPS - 1, Math.floor((t.count / max) ** 0.5 * TILE_STEPS));
  return `<button type="button" class="tile t-${size} step-${step}${selected ? ' sel' : ''}" data-focus="${esc(anchorKey(t.anchor))}"
      style="left:${r.x.toFixed(1)}px;top:${r.y.toFixed(1)}px;width:${(r.w - 3).toFixed(1)}px;height:${(r.h - 3).toFixed(1)}px"
      aria-pressed="${selected}" aria-label="${esc(`${t.zh} ${t.value}，${t.count} 场，${t.newCount} 场新发布`)}">
    <span class="t-name">${esc(t.zh)}</span>
    ${size !== 'sm' ? `<span class="t-en">${esc(t.value)}</span>` : ''}
    <span class="t-count">${t.count}<small> 场</small>${t.newCount && size !== 'sm' ? ` <span class="t-new">${t.newCount} 新发布</span>` : ''}</span>
    ${tileDetail(t, r, size)}
  </button>`;
}

function topicRows(catalog) {
  return countBy(catalog.sessions, FACET.topic.values).map(([value, count]) => {
    const st = anchorStats(catalog, { facet: 'topic', value });
    return { anchor: st.anchor, value, zh: TOPICS[value]?.zh ?? value, count, newCount: st.newSessions.length, areas: st.rowsOf('area'), services: st.rowsOf('service') };
  });
}

function drawTreemap(el, topics, focusKey) {
  const W = el.clientWidth;
  if (!W) return;
  const H = Math.round(W < 640 ? W * 1.9 : Math.min(620, W * 0.62));
  el.style.height = `${H}px`;
  const rects = squarify(topics.map((t) => t.count), W, H);
  const max = topics[0].count;
  el.innerHTML = topics.map((t, i) => tile(t, rects[i], max, anchorKey(t.anchor) === focusKey)).join('');
  for (const b of el.children) fitTile(b);
}

// Pixel thresholds cannot predict how a CJK name wraps, so measure and shed detail until it fits.
const SHED = ['.t-lists', '.t-sub:last-child', '.t-sub', '.t-new', '.t-en'];
const overflows = (b) => {
  const last = b.lastElementChild;
  return b.scrollWidth > b.clientWidth + 1 || last.offsetTop + last.offsetHeight > b.clientHeight - 4;
};
function fitTile(b) {
  for (const sel of SHED) {
    if (!overflows(b)) return;
    b.querySelector(sel)?.remove();
  }
  if (overflows(b)) b.classList.add('t-tight');
}

const SUB_FACETS = { topic: ['area', 'service'], area: ['service', 'topic'], service: ['area', 'service'] };
const SUB_TITLE = { area: '细分方向', service: '热门服务', topic: '所属主题' };

function focusPanel(catalog, anchor) {
  const st = anchorStats(catalog, anchor);
  const f = FACET[anchor.facet];
  const zh = anchorLabel(anchor);
  const subs = SUB_FACETS[anchor.facet].map((k) => {
    const rows = st.rowsOf(k).slice(0, 6);
    return rows.length ? `<div class="sub"><h4>${k === anchor.facet ? '常一起出现的服务' : SUB_TITLE[k]}</h4>${bars(rows, { max: st.count, link: (r) => href({ f: anchorKey(r.anchor) }), focus: (r) => anchorKey(r.anchor) })}</div>` : '';
  }).join('');
  const levelMax = Math.max(1, ...st.levels.map((l) => l.count));
  return `<div class="focus-head">
      ${anchor.facet !== 'topic' ? `<a class="crumb" href="./">主题全景</a> <span aria-hidden="true">›</span> <span class="muted">${esc(f.label)}</span>` : `<span class="muted">${esc(f.label)}</span>`}
      <h3>${esc(zh)} ${zh !== anchor.value ? `<small>${esc(anchor.value)}</small>` : ''}</h3>
      <dl class="kpis">
        <div><dt>场次</dt><dd>${st.count}</dd></div>
        <div><dt>新发布</dt><dd>${st.newSessions.length}</dd></div>
        <div><dt title="AWS Events 频道已发布录像">已有录像</dt><dd><a href="${href({ view: 'search', [anchor.facet]: anchor.value, rec: 'has' })}">${st.recorded}</a></dd></div>
      </dl>
    </div>
    <div class="levels" role="img" aria-label="${esc(`级别分布: ${st.levels.map((l) => `${l.label} 级 ${l.count} 场`).join('，')}`)}">
      ${st.levels.map((l) => `<div class="lv" title="${l.label} ${l.en}: ${l.count} 场"><span class="lv-col" style="height:${((100 * l.count) / levelMax).toFixed(0)}%"></span><span class="lv-n">${l.count}</span><span class="lv-l">${l.label}</span></div>`).join('')}
    </div>
    <div class="subs">${subs}</div>
    ${st.newSessions.length ? `<div class="sub"><h4>本届新发布 (${st.newSessions.length})</h4><ul class="newlist">${st.newSessions.slice(0, 4).map((s) => `<li><a href="${href({ s: s.id })}" data-open="${esc(s.id)}"><span class="code">${esc(s.id)}</span> ${esc(s.title)}</a></li>`).join('')}</ul></div>` : ''}
    <div class="focus-actions">
      <a class="btn primary" href="${anchorHref('learn', anchor)}">生成「${esc(zh)}」学习路径</a>
      <a class="btn ghost" href="${href({ view: 'search', [anchor.facet]: anchor.value })}">搜索全部 ${st.count} 场</a>
    </div>`;
}

function topicTable(topics) {
  return `<table class="ttable"><caption class="sr-only">各主题场次</caption>
    <thead><tr><th scope="col">主题</th><th scope="col" class="num">场次</th><th scope="col" class="num">新发布</th><th scope="col">热门方向</th><th scope="col">热门服务</th></tr></thead>
    <tbody>${topics.map((t) => `<tr><th scope="row"><a href="${href({ f: anchorKey(t.anchor) })}" data-focus="${esc(anchorKey(t.anchor))}">${esc(t.zh)}</a><small>${esc(t.value)}</small></th>
      <td class="num">${t.count}</td><td class="num">${t.newCount || ''}</td>
      <td>${t.areas.slice(0, 3).map((a) => esc(a.label)).join('、')}</td><td>${t.services.slice(0, 3).map((a) => esc(a.label)).join('、')}</td></tr>`).join('')}</tbody></table>`;
}

let topicsMemo = null;

export function renderMap(el, catalog, params, nav) {
  const topics = topicsMemo ??= topicRows(catalog);
  const focus = parseAnchor(params.get('f')) ?? topics[0].anchor;
  const asTable = params.get('map') === 'table';
  const total = catalog.sessions.length;
  const ai = topics[0];
  const topArea = countBy(catalog.sessions, FACET.area.values)[0];
  const svcRows = countBy(catalog.sessions, FACET.service.values);
  const newCount = catalog.sessions.filter((s) => s.isNew).length;
  const keynotes = catalog.sessions.filter((s) => s.type === 'Keynote');
  const recorded = catalog.sessions.filter((s) => s.rec === 'has').length;
  const hotServices = svcRows.slice(0, 12).map(([v, count]) => ({
    anchor: { facet: 'service', value: v }, label: shortService(v), title: v, count,
    isNew: catalog.sessions.filter((s) => s.isNew && s.services.includes(v)).length,
  }));

  el.innerHTML = `
  <section class="hero">
    <p class="eyebrow">AWS re:Invent 2026 · 11月29日 到 12月4日 · 拉斯维加斯</p>
    <h1>今年 re:Invent 讲了什么?</h1>
    <p class="lede">${total} 场独立内容里，<strong>${esc(ai.zh)}</strong> 占了 ${ai.count} 场 (${Math.round((100 * ai.count) / total)}%)。
      最热的方向是 <strong>${esc(FACET.area.display(topArea[0]))}</strong> (${topArea[1]} 场)，被提到最多的服务是 <strong>${esc(shortService(svcRows[0][0]))}</strong> (${svcRows[0][1]} 场)。
      下面的地图按场次大小展示 ${topics.length} 个主题，点开任一主题看它的细分方向、热门服务和新发布。</p>
    <dl class="stats">
      <div><dt>独立场次</dt><dd>${total}</dd><small>由 ${catalog.rawCount} 个时段合并 (重复场 / 转播 / 分流)</small></div>
      <div><dt>涉及服务</dt><dd>${svcRows.length}</dd><small>${FACET.area.label} ${countBy(catalog.sessions, FACET.area.values).length} 个</small></div>
      <div><dt>新发布场次</dt><dd>${newCount}</dd><small>标注 New launch</small></div>
      <div><dt>已有录像</dt><dd><a href="${href({ view: 'search', rec: 'has' })}">${recorded}</a></dd><small>AWS Events 频道已发布。另有 ${catalog.sessions.filter((s) => s.rec === 'likely').length} 场按往年惯例通常有录像</small></div>
    </dl>
  </section>

  <section class="landscape" aria-labelledby="land-h">
    <div class="sec-head">
      <div><h2 id="land-h">主题全景</h2><p class="muted">面积代表场次数。一个场次可属于多个主题，所以面积之和大于总场次。</p></div>
      <div class="seg" role="group" aria-label="展示方式">
        <a href="${href({ f: anchorKey(focus) })}" aria-current="${!asTable}">地图</a>
        <a href="${href({ f: anchorKey(focus), map: 'table' })}" aria-current="${asTable}">表格</a>
      </div>
    </div>
    <div class="land-grid">
      <div class="land-main">${asTable ? topicTable(topics) : '<div class="treemap" id="treemap"></div>'}</div>
      <aside class="focus" id="focus" aria-live="polite">${focusPanel(catalog, focus)}</aside>
    </div>
  </section>

  <section aria-labelledby="key-h">
    <div class="sec-head"><div><h2 id="key-h">先看主题演讲</h2><p class="muted">${keynotes.length} 场主题演讲最能概括今年的方向。${keynotes.every((s) => s.talk) ? '都已有官方录像和中英字幕。' : keynotes.every((s) => s.rec === 'has') ? '都已有官方录像。' : `${esc(REC.likely.label)}。`}</p></div></div>
    <div class="keynotes">${keynotes.map((s) => card(s, { abstract: true })).join('')}</div>
  </section>

  <section aria-labelledby="svc-h" class="two-col">
    <div>
      <div class="sec-head"><div><h2 id="svc-h">最热门的服务</h2><p class="muted">按提及场次。「新」为其中的新发布场次数。</p></div></div>
      ${bars(hotServices, { link: (r) => href({ f: anchorKey(r.anchor) }), focus: (r) => anchorKey(r.anchor) })}
    </div>
    <div class="next-steps">
      <h2>接下来</h2>
      <a class="step" href="${href({ view: 'foryou' })}"><strong>为你推荐</strong><span>填 4 项画像，得到带理由的排序清单</span></a>
      <a class="step" href="${href({ view: 'learn' })}"><strong>学习路径</strong><span>选一个主题或服务，按由浅入深排好，录像形式优先</span></a>
      <a class="step" href="${href({ view: 'search', rec: 'has' })}"><strong>已有录像的场次</strong><span>${recorded} 场已在 AWS Events 频道发布，可以直接补课</span></a>
      <a class="step" href="${href({ view: 'search', tag: 'New launch' })}"><strong>全部新发布</strong><span>${newCount} 场 New launch 场次</span></a>
      <a class="step" href="${href({ view: 'search' })}"><strong>搜索与筛选</strong><span>按代码、标题、讲者或任意维度查找</span></a>
    </div>
  </section>`;

  const tm = el.querySelector('#treemap');
  const draw = () => tm && drawTreemap(tm, topics, anchorKey(parseAnchor(new URLSearchParams(location.search).get('f')) ?? topics[0].anchor));
  draw();
  if (tm) {
    let w = tm.clientWidth;
    const ro = new ResizeObserver(() => { if (tm.clientWidth !== w) { w = tm.clientWidth; draw(); } });
    ro.observe(tm);
    nav.onLeave(() => ro.disconnect());
  }
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-focus]');
    if (!t) return;
    e.preventDefault();
    nav.replace({ ...Object.fromEntries(new URLSearchParams(location.search)), f: t.dataset.focus });
    el.querySelector('#focus').innerHTML = focusPanel(catalog, parseAnchor(t.dataset.focus));
    for (const b of el.querySelectorAll('.tile')) {
      const on = b.dataset.focus === t.dataset.focus;
      b.classList.toggle('sel', on);
      b.setAttribute('aria-pressed', on);
    }
    const panel = el.querySelector('#focus').getBoundingClientRect();
    if (panel.top < 0 || panel.top > innerHeight * 0.6) el.querySelector('#focus').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
