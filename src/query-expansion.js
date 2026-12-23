/**
 * Small, offline bilingual terminology helper for retrieval.
 *
 * This is deliberately not a general-purpose translator. It expands a query
 * with domain terms in the other language so the local embedding model can
 * retrieve equivalent-language literature without requiring the user to choose
 * a language filter. Both the original and expanded queries are searched.
 */

const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const LATIN_RE = /[A-Za-z]/u;
const ASCII_WORD_RE = /[a-z0-9]+/g;

// The first English spelling is used when expanding Chinese -> English. Other
// spellings are accepted when looking for concepts in an English query.
const TERMS = [
  { zh: '破片战斗部', en: ['fragmentation warhead', 'fragmenting warhead', 'fragmenting warheads'] },
  { zh: '活性破片战斗部', en: ['reactive fragment warhead', 'reactive fragment warheads'] },
  { zh: '破片飞散特性', en: ['fragmentation characteristics', 'fragment dispersion characteristics'] },
  { zh: '破片飞散', en: ['fragment dispersion', 'fragment dispersal'] },
  { zh: '破片初速', en: ['fragment velocity', 'initial fragment velocity', 'fragment initial velocity'] },
  { zh: '飞散角', en: ['dispersion angle', 'dispersion angles', 'fragmentation angle'] },
  { zh: '空间分布', en: ['spatial distribution', 'spatial distributions'] },
  { zh: '活性破片', en: ['reactive fragment', 'reactive fragments'] },
  { zh: '反应材料', en: ['reactive material', 'reactive materials'] },
  { zh: '毁伤后效', en: ['behind armor effects', 'behind-armor effects', 'damage aftereffects', 'after armor effects'] },
  { zh: '毁伤增强效应', en: ['damage enhancement effect', 'damage enhancement effects', 'damage-enhancement effects'] },
  { zh: '毁伤评估方法', en: ['damage assessment method', 'damage assessment methods'] },
  { zh: '毁伤效能评估', en: ['damage effectiveness assessment', 'damage effectiveness evaluation'] },
  { zh: '毁伤评估', en: ['damage assessment', 'damage evaluation'] },
  { zh: '毁伤效能', en: ['damage effectiveness'] },
  { zh: '毁伤机理', en: ['damage mechanism', 'damage mechanisms'] },
  { zh: '毁伤增强', en: ['damage enhancement'] },
  { zh: '聚能装药', en: ['shaped charge', 'shaped charges'] },
  { zh: '射流形成', en: ['jet formation'] },
  { zh: '含能结构材料', en: ['energetic structural material', 'energetic structural materials'] },
  { zh: '含能材料', en: ['energetic material', 'energetic materials'] },
  { zh: '能量释放', en: ['energy release', 'energy releases'] },
  { zh: '力学性能', en: ['mechanical property', 'mechanical properties', 'mechanical performance'] },
  { zh: '高速弹体', en: ['high velocity projectile', 'high-velocity projectile', 'high velocity projectiles', 'high-velocity projectiles'] },
  { zh: '混凝土靶', en: ['concrete target', 'concrete targets'] },
  { zh: '破坏模式', en: ['failure mode', 'failure modes'] },
  { zh: '数值模拟方法', en: ['numerical simulation method', 'numerical simulation methods'] },
  { zh: '数值模拟', en: ['numerical simulation', 'numerical simulations'] },
  { zh: '钨合金长杆弹', en: ['tungsten alloy long rod', 'tungsten alloy long rods', 'tungsten alloy long rod projectile'] },
  { zh: '长杆弹', en: ['long rod', 'long rods', 'long rod projectile', 'long rod projectiles'] },
  { zh: '钨合金', en: ['tungsten alloy', 'tungsten alloys'] },
  { zh: '高速侵彻', en: ['high velocity penetration', 'high-velocity penetration'] },
  { zh: '金属装甲', en: ['metallic armor', 'metallic armour', 'metal armor'] },
  { zh: '破坏行为', en: ['failure behavior', 'failure behaviour'] },
  { zh: '超高速碰撞', en: ['hypervelocity impact', 'hypervelocity impacts', 'hypervelocity collision'] },
  { zh: '碎片云', en: ['debris cloud', 'debris clouds'] },
  { zh: '爆炸载荷', en: ['blast loading', 'blast load', 'explosive loading'] },
  { zh: '混凝土结构', en: ['concrete structure', 'concrete structures'] },
  { zh: '动态响应', en: ['dynamic response', 'dynamic responses'] },
  { zh: '破坏机理', en: ['failure mechanism', 'failure mechanisms'] },
  { zh: '研究进展', en: ['research progress', 'research advances'] },
  { zh: '研究现状', en: ['current research status', 'research status', 'current understanding'] },
  { zh: '主要特点', en: ['main characteristics', 'main features'] },
  { zh: '研究方向', en: ['research direction', 'research directions'] },
  { zh: '关键问题', en: ['key issue', 'key issues', 'key problems'] },
  { zh: '飞机目标', en: ['aircraft target', 'aircraft targets'] },
  { zh: '战斗部威力', en: ['warhead lethality', 'warhead power', 'warhead lethality evaluation'] },
  { zh: '战斗部', en: ['warhead', 'warheads'] },
  { zh: '破片', en: ['fragment', 'fragments', 'fragmenting', 'fragmentation'] },
  { zh: '侵彻', en: ['penetration', 'penetrating', 'penetrate', 'penetrates'] },
  { zh: '释能', en: ['energy release', 'energy releasing'] },
  { zh: '适用性', en: ['applicability', 'capabilities', 'suitability'] },
  { zh: '常用方法', en: ['common methods', 'commonly used methods'] },
  { zh: '影响因素', en: ['influencing factors', 'affecting factors', 'factors'] },
  { zh: '特性', en: ['characteristics', 'characteristic'] },
  { zh: '评价', en: ['evaluation', 'evaluate', 'evaluating'] },
  { zh: '发展', en: ['development', 'developments', 'developed'] },
  { zh: '变形', en: ['deformation'] },
  { zh: '侵蚀', en: ['erosion'] },
];

const ZH_TERMS = [...TERMS].sort((a, b) => b.zh.length - a.zh.length);
const EN_ALIASES = [];
for (const term of TERMS) {
  for (const alias of term.en) {
    const words = alias.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
    if (words.length > 0) EN_ALIASES.push({ words, zh: term.zh });
  }
}
EN_ALIASES.sort((a, b) => b.words.length - a.words.length);

/** Coarse script class used only to balance retrieval candidates. */
export function textLanguage(value) {
  const text = String(value ?? '');
  if (HAN_RE.test(text)) return 'zh';
  if (LATIN_RE.test(text)) return 'en';
  return 'other';
}

/** Whether the text contains Han characters. */
export function hasHan(value) {
  return HAN_RE.test(String(value ?? ''));
}

/**
 * @param {string} query
 * @returns {{ direction: 'zh-en'|'en-zh', text: string, matched: string[] }|null}
 */
export function expandQuery(query) {
  if (typeof query !== 'string') return null;
  const input = query.trim();
  if (input === '') return null;
  if (HAN_RE.test(input)) {
    const out = [];
    const matched = [];
    let ascii = '';
    const flushAscii = () => {
      if (ascii !== '') { out.push(ascii.trim()); ascii = ''; }
    };
    for (let i = 0; i < input.length;) {
      const ch = input[i];
      if (/[A-Za-z0-9_-]/.test(ch)) { ascii += ch; i += 1; continue; }
      flushAscii();
      let found = null;
      for (const term of ZH_TERMS) if (input.startsWith(term.zh, i)) { found = term; break; }
      if (found !== null) {
        out.push(found.en[0]);
        matched.push(found.zh);
        i += found.zh.length;
      } else {
        i += 1;
      }
    }
    flushAscii();
    const text = out.join(' ').replace(/\s+/g, ' ').trim();
    return text !== '' && matched.length > 0 ? { direction: 'zh-en', text, matched } : null;
  }

  const words = input.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return null;
  const out = [];
  const matched = [];
  for (let i = 0; i < words.length;) {
    let found = null;
    for (const item of EN_ALIASES) {
      if (i + item.words.length > words.length) continue;
      if (item.words.every((word, offset) => words[i + offset] === word)) { found = item; break; }
    }
    if (found !== null) {
      out.push(found.zh);
      matched.push(found.zh);
      i += found.words.length;
    } else {
      i += 1;
    }
  }
  return out.length > 0 ? { direction: 'en-zh', text: out.join(' '), matched } : null;
}

export { ASCII_WORD_RE };
