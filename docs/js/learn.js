import { FACET, TOPICS, TYPES, REC, recAtLeast, levelLabel, anchorLabel, shortService, youtubeSearch, ROLE_ZH } from './domain.js';
import { matchesAnchor } from './catalog.js';
import { ytWatch } from './talks.js';

export const LEVEL_FIT = {
  new: { label: '刚接触', hint: '偏 100 到 200 级', ideal: [100, 200] },
  mid: { label: '有实践经验', hint: '偏 200 到 300 级', ideal: [200, 300] },
  adv: { label: '资深', hint: '偏 300 到 400 级', ideal: [300, 400] },
  expert: { label: '专家', hint: '偏 400 到 500 级', ideal: [400, 500] },
};

// Weights are a lookup table so the reason text and the score never disagree.
const W = { service: 4, area: 3, topic: 2, role: 2, levelFit: 2, levelNear: 0.5, levelFar: -3, recHas: 3, recYes: 2, recNo: -2, isNew: 1, sponsored: -1, focused: 1 };
const INTEREST_KIND = { service: '服务', area: '方向', topic: '主题' };

export const PRESETS = [
  { label: 'AI 应用开发者', profile: { role: 'Developer / Engineer', level: 'mid', recorded: true, interests: [{ facet: 'area', value: 'Agentic AI' }, { facet: 'service', value: 'Amazon Bedrock AgentCore' }, { facet: 'service', value: 'Kiro' }] } },
  { label: '云架构师', profile: { role: 'Solution / Systems Architect', level: 'adv', recorded: true, interests: [{ facet: 'topic', value: 'Architecture' }, { facet: 'area', value: 'Resilience' }, { facet: 'area', value: 'Cost Optimization' }] } },
  { label: '安全工程师', profile: { role: 'Cloud Security Specialist', level: 'mid', recorded: true, interests: [{ facet: 'topic', value: 'Security & Identity' }, { facet: 'area', value: 'Application Security' }, { facet: 'area', value: 'Identity & Access Management' }] } },
  { label: '数据工程师', profile: { role: 'Data Engineer', level: 'mid', recorded: true, interests: [{ facet: 'topic', value: 'Analytics' }, { facet: 'topic', value: 'Databases' }, { facet: 'service', value: 'AWS Glue' }] } },
  { label: '技术管理者', profile: { role: 'IT Executive', level: 'new', recorded: true, interests: [{ facet: 'area', value: 'Innovation & Transformation' }, { facet: 'area', value: 'Agentic AI' }, { facet: 'topic', value: 'Migration & Modernization' }] } },
];

function levelReason(level, fit) {
  if (!level) return null;
  const [lo, hi] = LEVEL_FIT[fit].ideal;
  if (level >= lo && level <= hi) return { w: W.levelFit, text: `级别 ${levelLabel(level)}，符合你的水平` };
  if (level === lo - 100) return { w: W.levelNear, text: `级别 ${levelLabel(level)}，略浅` };
  if (level === hi + 100) return { w: W.levelNear, text: `级别 ${levelLabel(level)}，略有挑战` };
  return { w: W.levelFar, text: null };
}

export function recommend(catalog, profile) {
  const out = [];
  for (const s of catalog.sessions) {
    if (!s.learn) continue;
    const reasons = [];
    let score = 0;
    const add = (w, text, kind) => { score += w; if (text) reasons.push({ kind, text }); };
    let interestHits = 0;
    for (const a of profile.interests) {
      if (!matchesAnchor(s, a)) continue;
      interestHits++;
      add(W[a.facet], `${INTEREST_KIND[a.facet]}: ${anchorLabel(a)}`, 'interest');
      if (a.facet === 'service' && s.services.length <= 2) add(W.focused, null);
    }
    if (profile.interests.length && !interestHits) continue;
    if (profile.role && s.roles.includes(profile.role)) add(W.role, `面向 ${ROLE_ZH[profile.role]}`, 'role');
    const lv = levelReason(s.level, profile.level);
    if (lv) add(lv.w, lv.text, 'level');
    if (profile.recorded) {
      if (s.rec === 'has') add(W.recHas, REC.has.label, 'rec');
      if (s.rec === 'likely') add(W.recYes, REC.likely.label, 'rec');
      if (s.rec === 'unlikely') add(W.recNo, null);
    }
    if (s.isNew) add(W.isNew, '本届新发布', 'new');
    if (s.sponsored) add(W.sponsored, null);
    out.push({ s, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score || REC[a.s.rec].rank - REC[b.s.rec].rank || a.s.id.localeCompare(b.s.id));
}

export const STAGES = [
  { key: 'overview', label: '全景', hint: '主题演讲与主舞台，先建立全局认识', take: (s) => s.type === 'Keynote' || s.type === 'Mainstage' },
  { key: 'foundation', label: '打基础', hint: '100 到 200 级，概念、场景与入门实践', take: (s) => s.level === 100 || s.level === 200 },
  { key: 'core', label: '进阶', hint: '300 级，架构模式与最佳实践', take: (s) => s.level === 300 },
  { key: 'deep', label: '深入', hint: '400 级，深度原理与大规模实践', take: (s) => s.level === 400 },
  { key: 'expert', label: '专家', hint: '500 级，前沿与内部实现', take: (s) => s.level === 500 },
];

function anchorTerms(a) {
  if (a.facet === 'topic') return [a.value, ...(TOPICS[a.value]?.terms ?? [])];
  if (a.facet === 'service') return [...new Set([a.value, shortService(a.value)])];
  return [a.value];
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Keynotes carry no topic or service tags, so they join a path when their text names the anchor.
function keynoteMentions(s, a) {
  const re = new RegExp(`\\b(?:${anchorTerms(a).map(escapeRe).join('|')})\\b`, 'i');
  return re.test(`${s.title} ${s.abstract}`);
}

const focus = (s, a) => 1 / Math.max(1, FACET[a.facet].values(s).length);

// rec is a REC tier: keep only sessions at that tier or better.
export function buildPath(catalog, anchor, { rec = null } = {}) {
  const pool = catalog.sessions.filter((s) => s.learn
    && (matchesAnchor(s, anchor) || (s.type === 'Keynote' && keynoteMentions(s, anchor)))
    && (!rec || recAtLeast(s, rec)));
  const stages = STAGES.map((st) => ({ ...st, items: [] }));
  for (const s of pool) stages.find((st) => st.take(s))?.items.push(s);
  for (const st of stages) {
    st.items.sort((a, b) => Number(b.type === 'Keynote') - Number(a.type === 'Keynote')
      || REC[a.rec].rank - REC[b.rec].rank
      || Number(a.sponsored) - Number(b.sponsored)
      || focus(b, anchor) - focus(a, anchor)
      || Number(b.isNew) - Number(a.isNew)
      || a.id.localeCompare(b.id));
  }
  const kept = stages.filter((st) => st.items.length);
  return { anchor, stages: kept, total: kept.reduce((n, st) => n + st.items.length, 0) };
}

const STATUS_BOX = { watched: '[x]', want: '[ ]', none: '[ ]' };
const mdEscape = (t) => t.replace(/([[\]*_`])/g, '\\$1');

function mdLine(s, status) {
  const want = status === 'want' ? ' · 想看' : '';
  return `- ${STATUS_BOX[status]} **${s.id}** ${mdEscape(s.title)} · ${TYPES[s.type]?.zh ?? s.type} · ${levelLabel(s.level)} · ${REC[s.rec].label}${want} · ${s.video ? `[看录像](${ytWatch(s.video.id)})` : `[YouTube 搜索](${youtubeSearch(s.id)})`}`;
}

const MD_FOOTER = '\n---\n「已有录像」链接到 AWS Events 频道发布的录像。其余场次的录像标注依据往年 AWS 发布惯例推断，不代表 2026 年的实际情况，链接为 YouTube 搜索页。\n';

export function pathMarkdown(path, statusOf, today) {
  const done = path.stages.flatMap((st) => st.items).filter((s) => statusOf(s.id) === 'watched').length;
  const lines = [
    `# 学习路径: ${anchorLabel(path.anchor)} (${path.anchor.value})`,
    '',
    `AWS re:Invent 2026 · 生成于 ${today} · 共 ${path.total} 场 · 已看 ${done}`,
    '',
  ];
  path.stages.forEach((st, i) => {
    lines.push(`## ${i + 1}. ${st.label} (${st.items.length})`, '', `${st.hint}`, '');
    for (const s of st.items) lines.push(mdLine(s, statusOf(s.id)));
    lines.push('');
  });
  return lines.join('\n') + MD_FOOTER;
}

export function listMarkdown(groups, statusOf, today) {
  const lines = [`# 我的 re:Invent 2026 清单`, '', `生成于 ${today}`, ''];
  for (const g of groups) {
    if (!g.items.length) continue;
    lines.push(`## ${g.label} (${g.items.length})`, '');
    for (const s of g.items) lines.push(mdLine(s, statusOf(s.id)));
    lines.push('');
  }
  return lines.join('\n') + MD_FOOTER;
}
