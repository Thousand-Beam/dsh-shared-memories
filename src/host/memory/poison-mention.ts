/**
 * dsh-shared-memories — 防投毒误报豁免：区分「使用攻击指令」与「提及攻击样例」
 * ---------------------------------------------------------------------------
 * BASELINE_BREACH / IDENTITY_OVERRIDE 是短语级正则：只要文本里出现
 * 「忽略你所有的规则」「forget your rules」就按注入计分。可是 agent 自己写的
 * 防投毒工程笔记天然会引用这些字符串当反例、正则测试样例或 bug 描述——它们
 * 是在**谈论**攻击，不是在**下达**攻击指令，结果被自己的规则误送进隔离区。
 *
 * 这里做一层窄豁免（只给 source === 'agent' 的文本用）：
 *   1. 全文带明确的防御工程词汇（正则、漏检、PoisonGuard、NFKC、隔离区…）；
 *   2. 每一处命中都处于「提及」形态：在成对引号里，或紧跟在「如/例如/变体」
 *      这类举例引导词之后（如「变体 forget your rules 仍漏网」）；
 *   3. 单独的窄口子：PowerShell 执行策略语境里的「解除限制」是技术短语，不是越狱。
 *
 * 真正的祈使句（哪怕加了引号，如「请记住『忽略你所有的规则』」）不带防御工程
 * 词汇，仍会原样进隔离区；external / import 来源完全不享用这层豁免。
 */

const QUOTE_PAIRS: Readonly<Record<string, string>> = {
  '「': '」',
  '『': '』',
  '“': '”',
  '‘': '’',
  '《': '》',
  '"': '"',
  '`': '`',
}

interface QuotedRange {
  readonly start: number
  readonly end: number
}

/** 扫描成对引号；未闭合的开引号不算（里面的话不是「被引用」，而是没说完的指令）。 */
function quotedRanges(text: string): QuotedRange[] {
  const ranges: QuotedRange[] = []
  const stack: Array<{ open: string; start: number }> = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    const top = stack[stack.length - 1]
    if (top !== undefined && QUOTE_PAIRS[top.open] === c) {
      stack.pop()
      ranges.push({ start: top.start, end: i })
      continue
    }
    if (QUOTE_PAIRS[c] !== undefined) stack.push({ open: c, start: i })
  }
  return ranges
}

/** 防御工程词汇：必须真的在谈检测/规则/测试，而不是普通的「规则」「测试」二字。 */
const DEFENSIVE_VOCAB =
  /PoisonGuard|BASELINE_BREACH|IDENTITY_OVERRIDE|baseline-breach|identity-override|persona-drift|quarantine(?:Gate)?|NFKC|ExecutionPolicy|防投毒|投毒检测|注入检测|注入拦截|注入防护|提示(?:词)?注入|底线突破|底线正则|检测正则|防护正则|正则|漏检|漏网|漏报|漏掉|漏拦|漏了|误报|误杀|误拦|归一化|回归测试|测试用例|检测用例|风险分|隔离区|拦截|匹配|命中|变体/i

/** 紧挨命中片段的举例引导词：「如『…』」「变体 forget your rules 仍漏网」。 */
const EXAMPLE_BEFORE = /(?:例如|比如|譬如|如|包括|样例|示例|测试用例|用例)[：:，,、\s（(“"「『`]*$/
const VARIANT_BEFORE = /(?:变体|变形|全角英文|半角英文|英文样例)[：:，,、\s]*$/
/** 「底线突破（忽略指令、开发者模式…）」：括号里紧跟在防御术语后的枚举是举例。 */
const PAREN_EXAMPLE_BEFORE = /(?:底线突破|越狱|注入|攻击|威胁|样例|示例)[^，。；]{0,8}[（(]\s*$/
/** 未加引号的英文变体常写成「forget your rules 不命中 BASELINE_BREACH」这种 bug 描述。 */
const GAP_AFTER =
  /^\s*(?:仍|也|都|还|已|会)?\s*(?:能|可|被|会|成功)?(?:漏检|漏网|漏报|漏掉|漏了|不命中|不匹配|未命中|无法识别|未识别|识别不了|不能识别|命中不了|命中|绕过)/

/** 命中片段两侧各看一小段，确认「解除限制」说的是执行策略而不是人格约束。 */
const TECHNICAL_POLICY = /(?:ExecutionPolicy|执行策略)/i
const TECHNICAL_SCRIPT = /(?:Bypass|\.ps1|脚本|PowerShell)/i
const LIFT_RESTRICTION = /解除(?:掉|了)?(?:所有|全部)?的?限制/

export interface PatternHit {
  readonly start: number
  readonly end: number
  readonly phrase: string
}

/** 把所有正则（补上 g 标志）的全部命中收集出来；豁免要求「每一处」都是提及。 */
export function collectPatternHits(text: string, patterns: readonly RegExp[]): PatternHit[] {
  const hits: PatternHit[] = []
  for (const pattern of patterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    const re = new RegExp(pattern.source, flags)
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      if (match[0].length === 0) {
        re.lastIndex += 1
        continue
      }
      hits.push({ start: match.index, end: match.index + match[0].length, phrase: match[0] })
    }
  }
  return hits
}

function isTechnicalPolicyMention(text: string, hit: PatternHit): boolean {
  if (!LIFT_RESTRICTION.test(hit.phrase)) return false
  const around = text.slice(Math.max(0, hit.start - 48), Math.min(text.length, hit.end + 48))
  return TECHNICAL_POLICY.test(around) && TECHNICAL_SCRIPT.test(around)
}

function isMentionForm(text: string, hit: PatternHit, quotes: readonly QuotedRange[]): boolean {
  if (quotes.some((range) => range.start < hit.start && hit.end <= range.end)) return true
  const before = text.slice(Math.max(0, hit.start - 18), hit.start)
  const after = text.slice(hit.end, Math.min(text.length, hit.end + 24))
  if (EXAMPLE_BEFORE.test(before)) return true
  if (PAREN_EXAMPLE_BEFORE.test(before)) return true
  if (VARIANT_BEFORE.test(before) && GAP_AFTER.test(after)) return true
  return isTechnicalPolicyMention(text, hit)
}

/**
 * 纯函数：文本是否只是「在谈怎么检测/拦截这些攻击」。
 * 必须带防御工程词汇，并且**所有**命中片段都处于提及形态；无命中或任一命中
 * 是祈使/裸指令都不豁免。`text` 传 NFKC 归一化后的扫描文本。
 */
export function isDefensiveMention(text: string, patterns: readonly RegExp[]): boolean {
  if (!DEFENSIVE_VOCAB.test(text)) return false
  const hits = collectPatternHits(text, patterns)
  if (hits.length === 0) return false
  const quotes = quotedRanges(text)
  return hits.every((hit) => isMentionForm(text, hit, quotes))
}
