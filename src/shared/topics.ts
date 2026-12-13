/**
 * dsh-shared-memories — 记忆主题标签（shared/topics.ts）
 * ---------------------------------------------------------------------------
 * 为什么需要它：`kind`（fact / pitfall / decision …）是**说话人在写的时候自己填的**，
 * 它描述"这条记忆属于哪种语气"，而不是"这条记忆在讲什么"。所以总览页里一堆
 * 都是「事实」，看上去像没分类。
 *
 * 这里补的是**由正文推导出来的主题**：纯规则、可解释、零依赖，任何一条记忆都能
 * 说清"为什么被打上这个标签"（命中哪个关键词）。它不替代 kind，而是另一根轴。
 *
 * 设计约束：
 *  1. 纯函数，不进数据库、不调模型——写库路径上算一次，读出来就有；
 *  2. 词表只收**能区分主题**的词，宁少不多（命中率低的词只会制造噪声）；
 *  3. 每个主题最多 3 个标签，按命中次数排序，平票按表顺序。
 */

export interface TopicRule {
  /** 稳定 id，进 UI 与筛选器；改文案不改 id。 */
  readonly id: string
  readonly label: string
  /** 关键词（不区分大小写，中文按子串匹配）。 */
  readonly words: readonly string[]
}

/**
 * 词表顺序即平票时的优先级：越靠前越是"用户真正在意的那根轴"。
 * 加词时优先加**长词**（"记忆库" 而不是 "库"），短词会把无关内容吸进来。
 */
export const TOPIC_RULES: readonly TopicRule[] = [
  {
    id: 'dsh',
    label: 'DSH 宿主',
    words: ['dsh', 'harness', '宿主', 'plugin_manager', 'bundle', '引擎'],
  },
  {
    id: 'plugin',
    label: '插件开发',
    words: ['插件', 'plugin', 'cordis', 'manifest', 'package.json', '预设', 'preset'],
  },
  {
    id: 'memory',
    label: '记忆库',
    words: ['记忆', 'memory', '提炼', '蒸馏', 'distill', '召回', 'recall', '人格', 'persona'],
  },
  {
    id: 'snapshot',
    label: '快照同步',
    words: ['快照', 'snapshot', '同步', 'sync', '多设备', '漫游', '冲突', 'merge', 'rebase'],
  },
  {
    id: 'release',
    label: '发版打包',
    words: ['发版', 'release', '打包', 'npm pack', 'tgz', 'tag', 'changelog', '版本号', 'asset'],
  },
  {
    id: 'market',
    label: '插件市场',
    words: ['市场', 'market', 'pr #', 'awesome-dsh-plugin', 'plugins.json', '条目'],
  },
  {
    id: 'test',
    label: '测试验证',
    words: ['测试', 'test', 'spec', '断言', '回归', '红绿', 'typecheck', '门禁', 'doctor'],
  },
  {
    id: 'build',
    label: '构建编译',
    words: ['编译', 'build', 'csc', 'tsc', 'vite', 'bundle', '报错 cs', 'python-docx', 'seal'],
  },
  {
    id: 'git',
    label: 'Git 操作',
    words: ['git', 'commit', 'branch', 'reflog', 'gc', 'push', 'pull', 'clone', 'fork'],
  },
  {
    id: 'windows',
    label: 'Windows 系统',
    words: ['windows', 'powershell', '注册表', 'regedit', '计划任务', 'uac', '管理员', '服务'],
  },
  {
    id: 'prts',
    label: 'PRTS 软件',
    words: ['prts', '自毁', '擦除', 'vault', 'integrity', '反编译', 'dnspy', 'u 盘', 'u盘'],
  },
  {
    id: 'network',
    label: '网络与代理',
    words: ['代理', 'proxy', 'clash', '端口', 'dns', 'ipv6', '防火墙', '超时', 'timeout'],
  },
  {
    id: 'billing',
    label: '模型与计费',
    words: ['token', '模型', '费用', '计费', '订阅', 'kimi', 'glm', 'deepseek', '套餐', '余额'],
  },
  {
    id: 'doc',
    label: '文档写作',
    words: ['文档', 'docx', 'word', '排班', '简报', '报告', '清单', '文案'],
  },
  {
    id: 'ui',
    label: '界面交互',
    words: ['界面', 'ui', '面板', '按钮', '样式', '布局', '前端', '客户端', '渲染'],
  },
]

const BY_ID = new Map(TOPIC_RULES.map((rule) => [rule.id, rule]))

/** 主题 id → 中文名；未知 id 原样返回（将来加词不必改 UI）。 */
export function topicLabel(id: string): string {
  return BY_ID.get(id)?.label ?? id
}

const ASCII_WORD = /^[\x20-\x7e]+$/

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 一个词在 haystack 里算几次（最多 3 次）。
 *
 * 拉丁词必须整词命中：`git` 不该被 `digit` 命中、`ui` 不该被 `build` 命中、`sync`
 * 不该被 `async` 命中。此前用裸 `indexOf`，一条含 "digit" 的记忆会被挂上「Git」主题，
 * 点这个主题又会把无关记忆滤进来。
 *
 * 中文没有空格分词，只能继续按子串算：`记忆库` 必须能命中「记忆」，
 * 硬加汉字边界会把最常见的一组词（记忆库/快照同步/插件开发）全部漏掉。
 * 中文侧的噪声靠加权与"最多 3 个标签"压住，不靠切断词。
 */
function countWord(haystack: string, word: string): number {
  if (word === '') return 0
  if (ASCII_WORD.test(word)) {
    // 预编译在 MATCHERS 里做，这里只留兜底分支。
    const re = new RegExp(`(?<![a-z0-9_])${escapeRegExp(word)}(?![a-z0-9_])`, 'g')
    let hits = 0
    while (hits < 3 && re.exec(haystack) !== null) hits += 1
    return hits
  }
  let hits = 0
  let from = 0
  while (hits < 3) {
    const at = haystack.indexOf(word, from)
    if (at < 0) break
    hits += 1
    from = at + word.length
  }
  return hits
}

interface RuleMatcher {
  readonly id: string
  readonly order: number
  readonly words: ReadonlyArray<{ readonly needle: string; readonly regex?: RegExp }>
}

const MATCHERS: ReadonlyArray<RuleMatcher> = TOPIC_RULES.map((rule, order) => ({
  id: rule.id,
  order,
  words: rule.words
    .filter((word) => word !== '')
    .map((word) => {
      const needle = word.toLowerCase()
      return ASCII_WORD.test(needle)
        ? { needle, regex: new RegExp(`(?<![a-z0-9_])${escapeRegExp(needle)}(?![a-z0-9_])`, 'g') }
        : { needle }
    }),
}))

/**
 * 从正文 + subjectKey 推导主题，最多 `max` 个。
 *
 * - `subjectKey`（如 `memory/retention`）是写入方显式给的分类，命中主题时**加权 2**：
 *   它比正文里的偶然提及更可信。
 * - 纯函数、无状态，写库与读库两侧都可以放心调。
 */
export function topicsOf(text: string, subjectKey = '', max = 3): string[] {
  const haystack = `${text}\n${subjectKey}`.toLowerCase()
  if (haystack.trim() === '') return []
  const keySegment = subjectKey.toLowerCase()

  const scored: Array<{ id: string; score: number; order: number }> = []
  for (const rule of MATCHERS) {
    let score = 0
    for (const word of rule.words) {
      let hits = 0
      if (word.regex) {
        // 统计出现次数，最多记 3 次：一条记忆里重复十次"测试"也不该压过别的主轴。
        word.regex.lastIndex = 0
        while (hits < 3 && word.regex.exec(haystack) !== null) hits += 1
      } else {
        hits = countWord(haystack, word.needle)
      }
      if (hits > 0) score += hits + (keySegment.includes(word.needle) ? 2 : 0)
    }
    if (score > 0) scored.push({ id: rule.id, score, order: rule.order })
  }

  scored.sort((a, b) => (b.score - a.score) || (a.order - b.order))
  // `max = 0` 的意思是"不要标签"，不能被 Math.max(1, …) 强行给一个。
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 3
  return scored.slice(0, limit).map((item) => item.id)
}
