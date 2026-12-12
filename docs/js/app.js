import { FACETS, FACET, ROLE_ZH, anchorKey, parseAnchor, anchorLabel } from './domain.js';
import { buildCatalog, runQuery, countBy, SORTS } from './catalog.js';
import { recommend, buildPath, pathMarkdown, listMarkdown, LEVEL_FIT, PRESETS } from './learn.js';
import { store, STATUS } from './store.js';
import { esc, href, anchorHref, card, detail, refreshStatus, pagedList, download, toast } from './ui.js';
import { renderMap, anchorStats } from './map.js';
import { loadIndex } from './talks.js';
import { renderTalks, renderTalk } from './talkview.js';

const $ = (sel, root = document) => root.querySelector(sel);
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date());

// Keeps keyboard focus on the "same" control when a region is re-rendered from state.
function rerender(el, html) {
  const fk = document.activeElement?.closest?.('[data-fk]')?.dataset.fk;
  el.innerHTML = html;
  if (fk) el.querySelector(`[data-fk="${CSS.escape(fk)}"]`)?.focus();
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制 Markdown 到剪贴板'); } catch { toast('复制失败，请改用下载'); }
}


function anchorOptions(catalog) {
  const opts = [];
  for (const key of ['topic', 'area', 'service']) {
    const f = FACET[key];
    for (const [v, n] of countBy(catalog.sessions, f.values)) {
      const zh = f.display(v);
      const text = key === 'service' ? `${f.label} · ${v}` : `${f.label} · ${zh}${zh !== v ? ` (${v})` : ''}`;
      opts.push({ text, n, anchor: { facet: key, value: v } });
    }
  }
  return opts;
}

function installDatalist(opts) {
  const dl = document.createElement('datalist');
  dl.id = 'anchor-list';
  dl.innerHTML = opts.map((o) => `<option value="${esc(o.text)}">${o.n} 场</option>`).join('');
  document.body.append(dl);
  return new Map(opts.map((o) => [o.text, o.anchor]));
}


const EMPTY_PROFILE = { role: null, level: 'mid', recorded: true, interests: [] };
const MAX_INTERESTS = 8;

function renderForYou(root, catalog, _params, nav) {
  let profile = { ...EMPTY_PROFILE, ...(store.profile ?? {}) };
  const roles = countBy(catalog.sessions, FACET.role.values);
  const quickTopics = countBy(catalog.sessions, FACET.topic.values).map(([v]) => ({ facet: 'topic', value: v }));
  const quickAreas = countBy(catalog.sessions, FACET.area.values).slice(0, 14).map(([v]) => ({ facet: 'area', value: v }));
  const has = (a) => profile.interests.some((x) => anchorKey(x) === anchorKey(a));
  let hideWatched = true;
  let onlyRecorded = false;

  root.innerHTML = `
    <section class="page-head"><h1>为你推荐</h1>
      <p class="lede">填写下面 4 项，我们从 ${catalog.sessions.length} 场里按匹配度排序，并写明每一场为什么推荐给你。画像只保存在本机浏览器。</p></section>
    <div class="fy-grid">
      <details class="profile-wrap" id="pf-wrap" open>
        <summary class="panel"><span id="pf-summary"></span><span class="link">修改画像</span></summary>
        <form class="panel profile" id="pf" aria-label="我的画像"></form>
      </details>
      <section id="recs" class="recs"></section>
    </div>`;
  const form = $('#pf', root);
  const recsEl = $('#recs', root);

  const chip = (a) => `<button type="button" class="chip toggle" data-fk="i:${esc(anchorKey(a))}" data-interest="${esc(anchorKey(a))}" aria-pressed="${has(a)}">${esc(anchorLabel(a))}</button>`;

  function drawForm() {
    rerender(form, `
      <fieldset><legend>快速开始</legend>
        <div class="chips">${PRESETS.map((p, i) => `<button type="button" class="chip preset" data-fk="p${i}" data-preset="${i}">${esc(p.label)}</button>`).join('')}</div>
      </fieldset>
      <fieldset><legend><label for="role">1. 你的角色</label></legend>
        <select id="role" data-fk="role"><option value="">不限角色</option>${roles.map(([r, n]) => `<option value="${esc(r)}" ${profile.role === r ? 'selected' : ''}>${esc(ROLE_ZH[r] ?? r)} · ${esc(r)} (${n})</option>`).join('')}</select>
      </fieldset>
      <fieldset><legend>2. 你的水平</legend>
        <div class="radios">${Object.entries(LEVEL_FIT).map(([k, v]) => `<label class="radio"><input type="radio" name="level" value="${k}" data-fk="lv:${k}" ${profile.level === k ? 'checked' : ''}><span><strong>${v.label}</strong><small>${v.hint}</small></span></label>`).join('')}</div>
      </fieldset>
      <fieldset><legend>3. 怎么看</legend>
        <div class="radios two">
          <label class="radio"><input type="radio" name="recorded" value="1" data-fk="rec1" ${profile.recorded ? 'checked' : ''}><span><strong>优先有录像的形式</strong><small>会后补课，讲座与主题演讲靠前</small></span></label>
          <label class="radio"><input type="radio" name="recorded" value="0" data-fk="rec0" ${profile.recorded ? '' : 'checked'}><span><strong>不限形式</strong><small>也想看白板讨论、工作坊</small></span></label>
        </div>
      </fieldset>
      <fieldset><legend>4. 你关心什么 <small>(${profile.interests.length} / ${MAX_INTERESTS})</small></legend>
        ${profile.interests.length ? `<div class="chips selected">${profile.interests.map((a) => `<button type="button" class="chip on" data-fk="x:${esc(anchorKey(a))}" data-interest="${esc(anchorKey(a))}" aria-label="移除 ${esc(anchorLabel(a))}">${esc(FACET[a.facet].label)} · ${esc(anchorLabel(a))} <span aria-hidden="true">×</span></button>`).join('')}</div>` : '<p class="muted small">还没有选择。可以点下面的主题与方向，或输入任意服务名。</p>'}
        <label class="field"><span class="small muted">添加主题、方向或服务 (如 Kiro、Bedrock、EKS)</span>
          <input type="text" list="anchor-list" id="add-interest" data-fk="add" placeholder="输入后从列表中选择" autocomplete="off"></label>
        <p class="sub-label">主题</p><div class="chips">${quickTopics.map(chip).join('')}</div>
        <p class="sub-label">热门方向</p><div class="chips">${quickAreas.map(chip).join('')}</div>
      </fieldset>`);
  }

  function drawSummary() {
    const parts = [profile.role ? ROLE_ZH[profile.role] : '不限角色', LEVEL_FIT[profile.level].label, `${profile.interests.length} 个兴趣`];
    $('#pf-summary', root).textContent = `我的画像: ${parts.join(' · ')}`;
  }

  function drawRecs() {
    drawSummary();
    if (!profile.role && !profile.interests.length) {
      recsEl.innerHTML = `<div class="empty-state"><h2>先选一个快速开始</h2><p>或者至少选择角色或一个兴趣，推荐会立即出现在这里。</p></div>`;
      return;
    }
    const matched = recommend(catalog, profile);
    const nRecorded = matched.filter((r) => r.s.rec === 'has').length;
    const all = onlyRecorded ? matched.filter((r) => r.s.rec === 'has') : matched;
    const items = (hideWatched ? all.filter((r) => store.status(r.s.id) !== 'watched') : all).map((r, i) => ({ ...r, rank: i + 1 }));
    recsEl.innerHTML = `<div class="recs-head">
        <h2>为你找到 ${all.length} 场</h2>
        <div class="recs-filters">
          <label class="check"><input type="checkbox" id="only-recorded" ${onlyRecorded ? 'checked' : ''}> 只看已有录像 (${nRecorded})</label>
          <label class="check"><input type="checkbox" id="hide-watched" ${hideWatched ? 'checked' : ''}> 隐藏已看</label>
        </div>
      </div>
      <p class="muted small">按匹配度排序。服务匹配权重最高，其次是方向、主题、角色和级别${profile.recorded ? '，已有录像和通常有录像的形式加分' : ''}。「已有录像」指 AWS Events 频道已发布，其余的录像判断依据往年惯例，非官方。</p>
      <div id="rec-list"></div>`;
    pagedList($('#rec-list', recsEl), items, (r) => card(r.s, { reasons: r.reasons, rank: r.rank }), { page: 20, empty: '没有符合画像的场次，试着减少兴趣或放宽水平。' });
  }

  function update(p) {
    profile = p;
    store.setProfile(profile);
    drawForm();
    drawRecs();
  }

  function toggleInterest(a) {
    if (has(a)) update({ ...profile, interests: profile.interests.filter((x) => anchorKey(x) !== anchorKey(a)) });
    else if (profile.interests.length >= MAX_INTERESTS) toast(`最多选择 ${MAX_INTERESTS} 个兴趣`);
    else update({ ...profile, interests: [...profile.interests, a] });
  }

  form.addEventListener('click', (e) => {
    const p = e.target.closest('[data-preset]');
    if (p) return update(structuredClone(PRESETS[p.dataset.preset].profile));
    const i = e.target.closest('[data-interest]');
    if (i) toggleInterest(parseAnchor(i.dataset.interest));
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'role') update({ ...profile, role: t.value || null });
    else if (t.name === 'level') update({ ...profile, level: t.value });
    else if (t.name === 'recorded') update({ ...profile, recorded: t.value === '1' });
    else if (t.id === 'add-interest') {
      const a = nav.anchors.get(t.value);
      if (a) { t.value = ''; if (!has(a)) toggleInterest(a); } else if (t.value) toast('请从下拉列表中选择');
    }
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  recsEl.addEventListener('change', (e) => {
    if (e.target.id === 'hide-watched') { hideWatched = e.target.checked; drawRecs(); }
    if (e.target.id === 'only-recorded') { onlyRecorded = e.target.checked; drawRecs(); }
  });

  if (store.profile && matchMedia('(max-width: 860px)').matches) $('#pf-wrap', root).open = false;
  drawForm();
  drawRecs();
  return {};
}


const POPULAR_LABEL = { topic: '热门主题', area: '热门方向', service: '热门 AWS 服务' };
// URL value of ?rec= on a learning path -> the REC tier it keeps. 1 predates the has tier and stays for old links.
const PATH_REC = { 1: { tier: 'unsure', label: '只看可能有录像的' }, has: { tier: 'has', label: '只看已有录像' } };
const RELATED = { topic: 'area', area: 'service', service: 'service' };

function renderLearn(root, catalog, params, nav) {
  const anchor = parseAnchor(params.get('a'));
  const recKey = PATH_REC[params.get('rec')] ? params.get('rec') : null;
  const popular = ['topic', 'area', 'service'].map((k) => ({
    k, items: countBy(catalog.sessions, FACET[k].values).slice(0, k === 'topic' ? 8 : 10).map(([v, n]) => ({ a: { facet: k, value: v }, n })),
  }));
  const picker = `<div class="panel picker">
      <label class="field"><span>选择一个主题、方向或服务</span>
        <input type="text" list="anchor-list" id="pick" data-fk="pick" placeholder="例如 Kiro、Agentic AI、Amazon EKS" autocomplete="off" value="${anchor ? esc(anchorLabel(anchor)) : ''}"></label>
      ${anchor ? '' : popular.map((g) => `<p class="sub-label">${POPULAR_LABEL[g.k]}</p><div class="chips">${g.items.map(({ a, n }) => `<a class="chip" href="${anchorHref('learn', a)}">${esc(anchorLabel(a))} <small>${n}</small></a>`).join('')}</div>`).join('')}
    </div>`;

  const pick = (input) => {
    const a = nav.anchors.get(input.value);
    if (a) nav.go({ view: 'learn', a: anchorKey(a) });
    else if (input.value) toast('请从下拉列表中选择');
  };
  root.addEventListener('change', (e) => { if (e.target.id === 'pick') pick(e.target); });

  if (!anchor) {
    root.innerHTML = `<section class="page-head"><h1>学习路径</h1>
      <p class="lede">选一个主题或服务，我们把相关场次按 <strong>全景、打基础、进阶、深入、专家</strong> 排好顺序。每个阶段里已有录像的场次和通常有录像的形式排在前面，方便会后补课。可以标记想看、已看，并导出 Markdown。</p></section>${picker}`;
    return {};
  }

  const path = buildPath(catalog, anchor, { rec: PATH_REC[recKey]?.tier });
  const items = path.stages.flatMap((st) => st.items);
  const has = items.filter((s) => s.rec === 'has').length;
  const likely = items.filter((s) => s.rec === 'likely').length;
  const recParts = [has && `${has} 场已有录像`, likely && `${likely} 场属于通常有录像的形式 (往年惯例推断)`].filter(Boolean);
  const recNote = recParts.length ? `，其中 ${recParts.join('，')}` : '';
  const related = anchorStats(catalog, anchor).rowsOf(RELATED[anchor.facet]).slice(0, 6);
  root.innerHTML = `<section class="page-head"><p class="eyebrow"><a href="${href({ view: 'learn' })}">学习路径</a> › ${esc(FACET[anchor.facet].label)}</p>
      <h1>${esc(anchorLabel(anchor))} ${anchorLabel(anchor) !== anchor.value ? `<small>${esc(anchor.value)}</small>` : ''}</h1>
      <p class="lede">共 ${path.total} 场，分 ${path.stages.length} 个阶段${recNote}。每个阶段里，已有录像和可能有录像的在前，赞助场次靠后，越聚焦于此的越靠前。</p></section>
    <div class="path-layout">
      <aside class="path-side panel">
        <div id="path-progress"></div>
        <ol class="toc">${path.stages.map((st, i) => `<li><a href="#stage-${st.key}"><span class="toc-n">${i + 1}</span><span class="toc-l">${esc(st.label)}</span><span class="toc-c" data-stage-done="${st.key}"></span></a></li>`).join('')}</ol>
        <div class="path-tools">
          ${Object.entries(PATH_REC).map(([k, f]) => `<a class="btn ghost" data-rec="${k}" href="${href({ view: 'learn', a: anchorKey(anchor), rec: recKey === k ? null : k })}" aria-pressed="${recKey === k}">${recKey === k ? '✓ ' : ''}${f.label}</a>`).join('')}
          <button type="button" class="btn" data-export="download">导出 Markdown</button>
          <button type="button" class="btn ghost" data-export="copy">复制</button>
        </div>
        ${related.length ? `<p class="sub-label">相关学习路径</p><div class="chips">${related.map((r) => `<a class="chip" href="${anchorHref('learn', r.anchor)}">${esc(r.label)} <small>${r.count}</small></a>`).join('')}</div>` : ''}
      </aside>
      <div>
        <ol class="stages">${path.stages.map((st, i) => `<li class="stage" id="stage-${st.key}">
            <div class="stage-head"><span class="stage-n" aria-hidden="true">${i + 1}</span>
              <div><h2>${esc(st.label)} <small>${st.items.length} 场</small></h2><p class="muted small">${esc(st.hint)}</p></div></div>
            <div class="stage-items" id="items-${st.key}"></div>
          </li>`).join('')}</ol>
        ${path.total ? '' : `<p class="empty">${recKey ? '这个范围下还没有符合录像筛选的场次，可以取消左侧的录像筛选。' : '这个范围下没有可学习的场次。'}</p>`}
        <details class="panel repick"><summary>换一个主题或服务</summary>${picker}</details>
      </div>
    </div>`;

  const PREVIEW = 4;
  for (const st of path.stages) {
    $(`#items-${st.key}`, root).innerHTML = st.items.slice(0, PREVIEW).map((s) => card(s, { compact: true })).join('')
      + (st.items.length > PREVIEW ? `<button type="button" class="btn ghost more" data-expand="${st.key}">展开其余 ${st.items.length - PREVIEW} 场</button>` : '');
  }
  const drawProgress = () => {
    const watched = items.filter((s) => store.status(s.id) === 'watched').length;
    const want = items.filter((s) => store.status(s.id) === 'want').length;
    const pct = items.length ? Math.round((100 * watched) / items.length) : 0;
    $('#path-progress', root).innerHTML = `<div class="progress-label"><strong>已看 ${watched} / ${items.length}</strong><span class="muted">想看 ${want}</span></div>
      <div class="progress" role="progressbar" aria-label="路径完成度" aria-valuemin="0" aria-valuemax="${items.length}" aria-valuenow="${watched}"><span style="width:${pct}%"></span></div>`;
    for (const st of path.stages) {
      const done = st.items.filter((s) => store.status(s.id) === 'watched').length;
      $(`[data-stage-done="${st.key}"]`, root).textContent = done ? `${done} / ${st.items.length}` : `${st.items.length}`;
    }
  };
  drawProgress();
  root.addEventListener('click', (e) => {
    const ex = e.target.closest('[data-expand]');
    if (ex) {
      const st = path.stages.find((x) => x.key === ex.dataset.expand);
      pagedList($(`#items-${st.key}`, root), st.items, (s) => card(s, { compact: true }), { page: 20 });
      return;
    }
    const exp = e.target.closest('[data-export]');
    if (!exp) return;
    const md = pathMarkdown(path, store.status, today());
    if (exp.dataset.export === 'copy') copy(md);
    else download(`reinvent2026-path-${anchor.value.replace(/[^\w]+/g, '-').toLowerCase()}.md`, md);
  });
  return { onStore: drawProgress };
}


function renderList(root, catalog) {
  const draw = () => {
    const groups = Object.entries(STATUS).map(([k, v]) => ({
      key: k, label: v.label,
      items: store.entries().filter(([, st]) => st === k).map(([id]) => catalog.byId.get(id)).filter(Boolean)
        .sort((a, b) => (a.level ?? 999) - (b.level ?? 999) || a.id.localeCompare(b.id)),
    }));
    const n = groups.reduce((a, g) => a + g.items.length, 0);
    root.innerHTML = `<section class="page-head"><h1>我的清单</h1>
        <p class="lede">在任何场次上点「想看」或「已看」就会出现在这里。数据只保存在本机浏览器 (localStorage)。</p></section>
      ${n ? `<div class="path-tools panel"><span>${groups.map((g) => `${g.label} ${g.items.length}`).join(' · ')}</span>
          <button type="button" class="btn" data-export="download">导出 Markdown</button>
          <button type="button" class="btn ghost" data-export="copy">复制</button>
          <button type="button" class="btn ghost danger" data-clear>清空</button></div>` : `<div class="empty-state"><h2>清单还是空的</h2><p>去 <a href="${href({ view: 'foryou' })}">为你推荐</a> 或 <a href="${href({ view: 'learn' })}">学习路径</a> 挑几场吧。</p></div>`}
      ${groups.filter((g) => g.items.length).map((g) => `<section class="list-group"><h2>${g.label} <small>${g.items.length}</small></h2>${g.items.map((s) => card(s, { abstract: false })).join('')}</section>`).join('')}`;
    root.onclick = (e) => {
      const ex = e.target.closest('[data-export]');
      if (ex) {
        const md = listMarkdown(groups, store.status, today());
        if (ex.dataset.export === 'copy') copy(md); else download('reinvent2026-my-list.md', md);
      }
      if (e.target.closest('[data-clear]') && confirm('确定清空全部想看与已看记录?')) store.clearProgress();
    };
  };
  draw();
  return { onStore: draw };
}


function readFilters(params) {
  const sel = {};
  for (const f of FACETS) { const v = params.getAll(f.key); if (v.length) sel[f.key] = new Set(v); }
  return { q: params.get('q') ?? '', sel, sort: SORTS[params.get('sort')] ? params.get('sort') : 'relevance' };
}

function filtersToParams(st) {
  const p = { view: 'search', q: st.q.trim() || null, sort: st.sort === 'relevance' ? null : st.sort };
  for (const [k, set] of Object.entries(st.sel)) if (set.size) p[k] = [...set];
  return p;
}

function renderSearch(root, catalog, params, nav) {
  const st = readFilters(params);
  const expanded = new Set();
  const optFilter = {};
  root.innerHTML = `<section class="page-head compact"><h1>搜索与筛选</h1></section>
    <div class="search-layout">
      <div class="search-top">
        <div class="searchbar">
          <input type="search" id="q" value="${esc(st.q)}" placeholder="搜索标题、摘要、代码、讲者、服务… (中英文均可)" aria-label="搜索场次" autocomplete="off">
          <label class="sort"><span class="sr-only">排序</span><select id="sort">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
        </div>
        <div id="active" class="chips active"></div>
      </div>
      <details class="facets-wrap" id="facets-wrap" open>
        <summary>筛选 <span id="sel-count"></span></summary>
        <div class="facets">${FACETS.map((f) => `<fieldset class="facet" data-facet="${f.key}"><legend>${esc(f.label)}</legend>
          ${f.searchable ? `<input type="search" class="opt-filter" data-optfilter="${f.key}" placeholder="过滤${esc(f.label)}" aria-label="过滤${esc(f.label)}">` : ''}
          <div class="opts" id="opts-${f.key}"></div></fieldset>`).join('')}</div>
      </details>
      <section class="results">
        <p id="count" class="count" aria-live="polite"></p>
        <div id="results"></div>
      </section>
    </div>`;
  if (matchMedia('(max-width: 860px)').matches) $('#facets-wrap', root).open = false;

  const optsHtml = (f, counts) => {
    const set = st.sel[f.key] ?? new Set();
    let rows = f.natural ? f.natural.map((v) => [v, counts.get(v) ?? 0]) : [...counts].sort((a, b) => b[1] - a[1]);
    for (const v of set) if (!rows.some(([x]) => x === v)) rows.push([v, 0]);
    const needle = optFilter[f.key]?.toLowerCase();
    if (needle) rows = rows.filter(([v]) => v.toLowerCase().includes(needle) || f.display(v).toLowerCase().includes(needle));
    const limit = expanded.has(f.key) || needle ? Infinity : f.limit ?? Infinity;
    const shown = rows.filter(([v], i) => i < limit || set.has(v));
    return shown.map(([v, n]) => {
      const zh = f.display(v);
      return `<label class="opt${n ? '' : ' zero'}"><input type="checkbox" data-fk="${esc(`${f.key}=${v}`)}" data-facet="${f.key}" value="${esc(v)}" ${set.has(v) ? 'checked' : ''}>
        <span class="opt-l">${esc(zh)}${f.en && zh !== v && f.key !== 'service' ? `<small>${esc(v)}</small>` : ''}</span><span class="opt-n">${n}</span></label>`;
    }).join('') + (rows.length > shown.length ? `<button type="button" class="link" data-fk="more:${f.key}" data-more="${f.key}">显示全部 ${rows.length} 项</button>` : '')
      + (expanded.has(f.key) && !needle && f.limit ? `<button type="button" class="link" data-fk="more:${f.key}" data-less="${f.key}">收起</button>` : '');
  };

  let last = null;
  function run({ push = false } = {}) {
    const t0 = performance.now();
    const res = runQuery(catalog, st);
    last = res;
    for (const f of FACETS) rerender($(`#opts-${f.key}`, root), optsHtml(f, res.counts[f.key]));
    const chips = Object.entries(st.sel).flatMap(([k, set]) => [...set].map((v) => `<button type="button" class="chip on" data-remove="${esc(k)}" data-value="${esc(v)}" aria-label="移除筛选 ${esc(FACET[k].label)} ${esc(FACET[k].display(v))}">${esc(FACET[k].label)}: ${esc(FACET[k].display(v))} <span aria-hidden="true">×</span></button>`));
    const nSel = chips.length;
    rerender($('#active', root), chips.join('') + (nSel || st.q ? '<button type="button" class="link" data-clear-all>清除全部</button>' : ''));
    $('#sel-count', root).textContent = nSel ? `(${nSel})` : '';
    $('#count', root).innerHTML = `找到 <strong>${res.hits.length}</strong> 场<span class="muted small"> · ${(performance.now() - t0).toFixed(0)} ms</span>`;
    pagedList($('#results', root), res.hits, (h) => card(h.s), { page: 30, empty: '没有匹配的场次。试试减少筛选条件，或换个关键词。' });
    (push ? nav.go : nav.replace)(filtersToParams(st), { silent: true });
  }

  const toggle = (k, v) => {
    const set = st.sel[k] ?? (st.sel[k] = new Set());
    set.has(v) ? set.delete(v) : set.add(v);
    if (!set.size) delete st.sel[k];
  };
  $('#q', root).addEventListener('input', (e) => { st.q = e.target.value; run(); });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'sort') { st.sort = t.value; run(); }
    else if (t.dataset.facet && t.type === 'checkbox') { toggle(t.dataset.facet, t.value); run(); }
  });
  root.addEventListener('input', (e) => {
    const k = e.target.dataset.optfilter;
    if (k) { optFilter[k] = e.target.value; rerender($(`#opts-${k}`, root), optsHtml(FACET[k], last.counts[k])); }
  });
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-more],[data-less],[data-remove],[data-clear-all]');
    if (!t) return;
    if (t.dataset.more) { expanded.add(t.dataset.more); run(); }
    else if (t.dataset.less) { expanded.delete(t.dataset.less); run(); }
    else if (t.dataset.remove) { toggle(t.dataset.remove, t.dataset.value); run(); }
    else { st.q = ''; $('#q', root).value = ''; for (const k of Object.keys(st.sel)) delete st.sel[k]; run(); }
  });
  run();
  if (!matchMedia('(max-width: 860px)').matches) $('#q', root).focus({ preventScroll: true });
  return {};
}


const VIEWS = {
  map: { label: '全景', render: renderMap },
  foryou: { label: '为你推荐', render: renderForYou },
  learn: { label: '学习路径', render: renderLearn },
  talks: { label: '录像字幕', render: renderTalks, inNav: (c) => !!c.talks },
  talk: { label: '录像字幕', render: renderTalk, navAs: 'talks' },
  list: { label: '我的清单', render: renderList },
  search: { label: '搜索', render: renderSearch },
};

function boot(catalog) {
  const viewEl = $('#view');
  const dlg = $('#dlg');
  let current = null;
  let lastSig = null;
  let leaveFns = [];
  let dialogPushed = false;

  const sigOf = (search) => { const p = new URLSearchParams(search); p.delete('s'); return p.toString(); };
  const nav = {
    anchors: installDatalist(anchorOptions(catalog)),
    onLeave: (fn) => leaveFns.push(fn),
    go(params) { history.pushState(null, '', href(params)); route(); },
    replace(params) { history.replaceState(null, '', href(params)); lastSig = sigOf(location.search); },
  };

  $('#nav').innerHTML = Object.entries(VIEWS).filter(([, v]) => !v.navAs && (v.inNav?.(catalog) ?? true)).map(([k, v]) =>
    `<a href="${href({ view: k === 'map' ? null : k })}" data-view="${k}">${v.label}${k === 'list' ? ' <span class="badge" id="list-badge"></span>' : ''}</a>`).join('');
  const badge = () => { $('#list-badge').textContent = store.entries().length || ''; };
  badge();

  function syncDialog(id) {
    const s = id && catalog.byId.get(id);
    if (s) {
      $('#dlg-content').innerHTML = detail(s);
      if (!dlg.open) dlg.showModal();
      $('#dlg-title').focus();
    } else if (dlg.open) dlg.close();
  }

  function route() {
    const params = new URLSearchParams(location.search);
    const key = VIEWS[params.get('view')] ? params.get('view') : 'map';
    const sig = sigOf(location.search);
    if (sig !== lastSig) {
      const changedView = current?.key !== key;
      leaveFns.forEach((fn) => fn());
      leaveFns = [];
      const root = document.createElement('div');
      root.className = `view view-${key}`;
      viewEl.replaceChildren(root);
      current = { key, hooks: VIEWS[key].render(root, catalog, params, nav) ?? {} };
      lastSig = sig;
      for (const a of document.querySelectorAll('#nav a')) a.toggleAttribute('aria-current', a.dataset.view === (VIEWS[key].navAs ?? key));
      document.title = `${VIEWS[key].label} · re:Invent 2026 导览`;
      if (changedView) scrollTo(0, 0);
    }
    syncDialog(params.get('s'));
  }

  function openDetail(id) {
    const p = new URLSearchParams(location.search);
    p.set('s', id);
    history.pushState(null, '', `?${p}`);
    dialogPushed = true;
    syncDialog(id);
  }

  dlg.addEventListener('close', () => {
    if (!new URLSearchParams(location.search).has('s')) return;
    if (dialogPushed) { dialogPushed = false; history.back(); return; }
    const p = new URLSearchParams(location.search);
    p.delete('s');
    history.replaceState(null, '', p.toString() ? `?${p}` : './');
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  document.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) { store.act(act.dataset.id, act.dataset.act); return; }
    if (e.target.closest('[data-close]')) { dlg.close(); return; }
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const open = e.target.closest('[data-open]');
    if (open) { e.preventDefault(); openDetail(open.dataset.open); return; }
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.origin !== location.origin || a.pathname !== location.pathname) return;
    if (a.hash && a.search === location.search) return;
    e.preventDefault();
    if (dlg.open) { dialogPushed = false; dlg.close(); }
    history.pushState(null, '', a.href);
    route();
  });
  addEventListener('popstate', () => { dialogPushed = false; route(); });

  store.subscribe((evt) => {
    if (evt.kind !== 'progress') return;
    refreshStatus(document, evt.id);
    badge();
    current?.hooks.onStore?.();
  });

  route();
}

async function main() {
  try {
    // A missing recordings.json (before find_recordings.mjs first runs) is a normal state, like a missing talk index.
    const recordings = fetch('data/recordings.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [res, talks] = await Promise.all([fetch('data/sessions.json'), loadIndex()]);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const catalog = buildCatalog(await res.json(), { recordings: await recordings, talks });
    const recorded = catalog.sessions.filter((s) => s.rec === 'has').length;
    $('#data-note').textContent = `数据: ${catalog.rawCount} 条目录记录，合并为 ${catalog.sessions.length} 场 · 抓取于 ${catalog.generatedAt.slice(0, 10)}${catalog.recordingsAt ? ` · ${recorded} 场已有录像，查找于 ${catalog.recordingsAt.slice(0, 10)}` : ''}`;
    boot(catalog);
  } catch (err) {
    $('#view').innerHTML = `<div class="empty-state"><h2>数据加载失败</h2><p>${esc(err.message)}。请通过 HTTP 服务访问本页面，而不是直接打开文件。</p></div>`;
    throw err;
  }
}

main();
