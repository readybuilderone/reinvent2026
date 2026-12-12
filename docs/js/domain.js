export const TOPICS = {
  'Artificial Intelligence': { zh: '人工智能', terms: ['AI', 'agent', 'agents', 'agentic'] },
  'Security & Identity': { zh: '安全与身份', terms: ['security'] },
  'Cloud Operations': { zh: '云运维', terms: ['operations', 'observability'] },
  'Business Agents': { zh: '业务智能体', terms: ['agents', 'business'] },
  'Architecture': { zh: '架构', terms: ['architecture'] },
  'Developer Tools': { zh: '开发者工具', terms: ['developer', 'developers'] },
  'Migration & Modernization': { zh: '迁移与现代化', terms: ['migration', 'modernization'] },
  'Industry Solutions': { zh: '行业解决方案', terms: ['industry'] },
  'Analytics': { zh: '数据分析', terms: ['analytics', 'data'] },
  'Compute': { zh: '计算', terms: ['compute', 'infrastructure', 'inference'] },
  'Databases': { zh: '数据库', terms: ['database', 'databases'] },
  'Serverless': { zh: '无服务器', terms: ['serverless'] },
  'Storage': { zh: '存储', terms: ['storage'] },
  'Containers': { zh: '容器', terms: ['containers', 'kubernetes'] },
  'Networking & Content Delivery': { zh: '网络与内容分发', terms: ['networking', 'network'] },
  'Application Integration': { zh: '应用集成', terms: ['integration'] },
  'Hybrid Cloud & Multicloud': { zh: '混合云与多云', terms: ['hybrid', 'multicloud'] },
  'Open Source': { zh: '开源', terms: ['open source'] },
};

export const AREA_ZH = {
  'Agentic AI': '智能体 AI', 'Generative AI': '生成式 AI', 'Innovation & Transformation': '创新与转型',
  'Cost Optimization': '成本优化', 'DevOps': 'DevOps', 'Automation': '自动化',
  'Monitoring & Observability': '监控与可观测性', 'Governance, Risk & Compliance': '治理、风险与合规',
  'Resilience': '韧性', 'Global Infrastructure': '全球基础设施', 'Machine Learning': '机器学习',
  'Application Security': '应用安全', 'Identity & Access Management': '身份与访问管理',
  'DevSecOps': 'DevSecOps', 'Lambda-Based Applications': '基于 Lambda 的应用',
  'Event-Driven Architecture': '事件驱动架构', 'Responsible AI': '负责任的 AI', 'Data Protection': '数据保护',
  'Network & Infrastructure Security': '网络与基础设施安全',
  'Threat Detection & Incident Response': '威胁检测与事件响应', 'Management & Governance': '管理与治理',
  'Well-Architected Framework': '架构完善框架', 'Training & Certification': '培训与认证',
  'Amazon Builds on AWS': 'Amazon 的 AWS 实践', 'Kubernetes': 'Kubernetes', 'Partner Enablement': '合作伙伴赋能',
  'Business Intelligence': '商业智能', 'Edge Computing': '边缘计算', 'Customer Enablement': '客户赋能',
  'Disaster Response & Recovery': '灾难响应与恢复', 'Open Data': '开放数据', 'Culture of Security': '安全文化',
  'VMware': 'VMware', 'Tech for Impact': '科技向善', 'Workforce Development': '人才发展',
  'Microsoft & .NET': '微软与 .NET', 'SaaS': 'SaaS', 'Front-End Web & Mobile': '前端 Web 与移动',
  'Zero Trust': '零信任', 'Cryptography and Post-Quantum': '密码学与后量子', 'Digital Sovereignty': '数字主权',
  'SAP': 'SAP', 'Threat Intelligence': '威胁情报', 'Robotics': '机器人', 'Internet of Things': '物联网',
  'Sustainability': '可持续发展', 'Oracle': 'Oracle', 'Quantum Technologies': '量子技术',
  'Inclusion': '包容性', 'Blockchain': '区块链', 'Privacy': '隐私',
};

export const ROLE_ZH = {
  'Developer / Engineer': '开发者 / 工程师', 'Solution / Systems Architect': '解决方案 / 系统架构师',
  'IT Professional / Technical Manager': 'IT 专业人员 / 技术经理', 'DevOps Engineer': 'DevOps 工程师',
  'IT Executive': 'IT 高管', 'Business Executive': '业务高管', 'Cloud Security Specialist': '云安全专家',
  'Data Engineer': '数据工程师', 'IT Administrator': 'IT 管理员', 'Academic / Researcher': '学术 / 研究人员',
  'Data Scientist': '数据科学家', 'System Administrator': '系统管理员', 'Advisor / Consultant': '顾问 / 咨询',
  'Entrepreneur (Founder/Co-Founder)': '创业者', 'Tech Explorer': '技术探索者', 'Sales / Marketing': '销售 / 市场',
  'Student': '学生', 'Venture Capitalist': '风险投资人', 'Press / Media Analyst': '媒体 / 分析师',
};

// rec is an inference from how AWS published past re:Invent videos, never a fact about 2026.
// learn=false keeps social and logistics formats out of recommendations and learning paths.
export const TYPES = {
  'Keynote': { zh: '主题演讲', rec: 'likely', learn: true },
  'Mainstage': { zh: '主舞台', rec: 'likely', learn: true },
  'Breakout session': { zh: '分组讲座', rec: 'likely', learn: true },
  'Lightning talk': { zh: '闪电演讲', rec: 'unsure', learn: true },
  'Chalk talk': { zh: '白板讨论', rec: 'unlikely', learn: true },
  'Workshop': { zh: '动手工作坊', rec: 'unlikely', learn: true },
  "Builders' session": { zh: '构建者小组', rec: 'unlikely', learn: true },
  'Code talk': { zh: '代码讲解', rec: 'unlikely', learn: true },
  'Lab': { zh: '实验', rec: 'unlikely', learn: true },
  'Bootcamp': { zh: '训练营', rec: 'unlikely', learn: true },
  'Exam prep': { zh: '备考', rec: 'unlikely', learn: true },
  'Gamified learning': { zh: '游戏化学习', rec: 'unlikely', learn: true },
  'Meetup': { zh: '交流会', rec: 'unlikely', learn: false },
  'Featured experience': { zh: '特色活动', rec: 'unlikely', learn: false },
  'Event service': { zh: '会务服务', rec: 'unlikely', learn: false },
  'Expo': { zh: '展区', rec: 'unlikely', learn: false },
};

// has is a fact (the AWS Events channel published the video); the other tiers are the guess from TYPES.
export const REC = {
  has: { label: '已有录像', short: '已有录像', rank: 0 },
  likely: { label: '往年惯例: 通常有录像', short: '通常有录像', rank: 1 },
  unsure: { label: '往年惯例: 不一定有录像', short: '不一定有录像', rank: 2 },
  unlikely: { label: '往年惯例: 通常无录像', short: '通常无录像', rank: 3 },
};
// A session passes a recording filter when its tier ranks at or above the filter's tier.
export const recAtLeast = (s, tier) => REC[s.rec].rank <= REC[tier].rank;

export const LEVELS = {
  100: { zh: '入门', en: 'Foundational' },
  200: { zh: '中级', en: 'Intermediate' },
  300: { zh: '高级', en: 'Advanced' },
  400: { zh: '专家', en: 'Expert' },
  500: { zh: '杰出', en: 'Distinguished' },
};

export const TAG_ZH = {
  'New launch': '新发布', 'Livestream': '直播', 'Simulcast': '同步转播', 'Overflow': '分流场',
  'Laptop required': '需带电脑', 'Walk-up only': '仅现场排队', 'Sponsored': '赞助场次',
};

export const FEATURE_ZH = {
  'Lecture-style': '讲座式', 'Discussion': '讨论', 'Hands-on': '动手实践', 'AWS Partners': 'AWS 合作伙伴',
  'Customer story': '客户案例', 'Peer networking': '同行交流', 'Community-led': '社区主导', 'Self-paced': '自定进度',
};

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const dayLabel = (d) => {
  const [y, m, day] = d.split('-').map(Number);
  return `${m}月${day}日 ${WEEKDAY[new Date(Date.UTC(y, m - 1, day)).getUTCDay()]}`;
};

export const shortService = (name) => {
  const paren = name.match(/\(([^)]+)\)$/);
  const base = paren ? paren[1] : name;
  return base.replace(/^(Amazon|AWS)\s+/, '') || name;
};

export const levelLabel = (l) => (l ? `${l} ${LEVELS[l].zh}` : '未分级');

export const youtubeSearch = (id) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`AWS re:Invent 2026 ${id}`).replace(/%20/g, '+')}`;

const byName = (table, key) => (v) => table[v]?.[key] ?? table[v] ?? v;

// One registry drives the filter sidebar, facet counts, chip labels, URL params and anchors.
// values(s) always returns an array so single- and multi-valued fields share one code path.
export const FACETS = [
  { key: 'rec', label: '录像', values: (s) => [s.rec], display: (v) => REC[v].short, natural: Object.keys(REC) },
  { key: 'topic', label: '主题', values: (s) => s.topics, display: byName(TOPICS, 'zh'), en: true, anchor: true },
  { key: 'type', label: '形式', values: (s) => [s.type], display: byName(TYPES, 'zh'), en: true },
  { key: 'level', label: '级别', values: (s) => (s.level ? [String(s.level)] : []), display: (v) => levelLabel(v), natural: ['100', '200', '300', '400', '500'] },
  { key: 'area', label: '方向', values: (s) => s.areas, display: (v) => AREA_ZH[v] ?? v, en: true, limit: 10, anchor: true },
  { key: 'service', label: 'AWS 服务', values: (s) => s.services, display: shortService, en: true, limit: 10, searchable: true, anchor: true },
  { key: 'role', label: '目标角色', values: (s) => s.roles, display: (v) => ROLE_ZH[v] ?? v, limit: 8 },
  { key: 'day', label: '日期 (拉斯维加斯时间)', values: (s) => s.days, display: dayLabel, natural: ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'] },
  { key: 'tag', label: '标签', values: (s) => s.tags, display: (v) => TAG_ZH[v] ?? v },
  { key: 'feature', label: '体验', values: (s) => s.features, display: (v) => FEATURE_ZH[v] ?? v },
  { key: 'industry', label: '行业', values: (s) => s.industries, display: (v) => v, limit: 8 },
];
export const FACET = Object.fromEntries(FACETS.map((f) => [f.key, f]));

export const anchorKey = (a) => `${a.facet}:${a.value}`;
export const parseAnchor = (str) => {
  const i = str?.indexOf(':') ?? -1;
  if (i < 0) return null;
  const facet = str.slice(0, i);
  return FACET[facet]?.anchor ? { facet, value: str.slice(i + 1) } : null;
};
export const anchorLabel = (a) => FACET[a.facet].display(a.value);
