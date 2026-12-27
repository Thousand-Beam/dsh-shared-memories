/**
 * 架构守卫：把「真机踩过的坑」转成机器可执行的约束。
 *
 * v0.3.4 修过一个幽灵 bug：插件直接删 `~/.dsh/storages/` 下的投影缓存与
 * workspace.json，跟宿主的 workspace registry 内存态打架，侧栏出现「未分组 +
 * 未命名」残骸。这里把「插件不得写宿主的 storages/ 目录」焊死：任何人再把
 * `storages` 路径构造加回代码，CI 立刻红。
 *
 * v0.6.18 的分层解耦之后，这里追加依赖方向守卫，防止后续改动把分层再搅回
 * 一锅粥（详见 docs/ARCHITECTURE.md）：
 *   - 分层矩阵：低层不得反向依赖高层，同层可依赖（http 除外）；
 *   - 禁止循环依赖；
 *   - 只有存储层（与诊断脚本 doctor）可以直接碰 node:sqlite；
 *   - 客户端不得直接 import Node 内建模块（只能走 shared/client）。
 *
 * v0.6.20 的二轮解耦把控制面业务继续下沉到 host/memory/console/**，再补两条：
 *   - HTTP handlers 不得直接取数据库或内嵌 SQL；
 *   - HTTP handlers 只能经 memory/console 的领域服务读写业务（不得绕过它直接
 *     import 低层的存储/快照/蒸馏/提示词/其它 memory 模块）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

// 用 import.meta.url 定位仓库根，不依赖 process.cwd()。测试被 tsc 编到
// .test-build/test/architecture.spec.js，向上两级就是仓库根。换目录跑
// `node --test` 时 process.cwd() 可能不是仓库根，readdir 会读错目录甚至失败。
const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', '..', 'src')

test('架构守卫：插件代码不得写宿主的 storages/ 目录', async () => {
  // readdir 失败必须抛错，不能静默吞掉让 offenders 为空——守卫自己挂了还显示
  // 绿灯是"守卫讽刺性地失效"的最坏情况。
  const names = await readdir(SRC, { recursive: true })

  const offenders: string[] = []
  for (const name of names) {
    if (!name.endsWith('.ts')) continue
    const text = await readFile(join(SRC, name), 'utf8')
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const trimmed = line.trim()
      // 允许注释里说明「为什么不碰 storages」；代码里出现 storages 路径构造才算犯规。
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
      if (line.includes('storages')) {
        offenders.push(`${name}:${i + 1}: ${trimmed}`)
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    '插件代码不得写宿主的 storages/ 目录（投影缓存与 workspace.json 是宿主持有状态，' +
      '插件直接改磁盘会跟宿主内存态打架，正是 v0.3.4 修的幽灵 bug）',
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// 分层依赖守卫
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 依赖分区。目录即层级，层级只能往「下」看（allowed 里列举的 zone）。
 * `support` 是配置/诊断/设置覆盖这类横向支撑；`app` 是组合根（index.ts 与
 * host/app/**）；`http` 是控制面接口层。客户端只能看 shared 与自己。
 */
type Zone =
  | 'shared'
  | 'storage'
  | 'memory'
  | 'prompt'
  | 'snapshot'
  | 'distill'
  | 'support'
  | 'http'
  | 'app'
  | 'client'

function zoneOf(rel: string): Zone | undefined {
  const r = rel.replace(/\\/g, '/')
  if (r.startsWith('shared/')) return 'shared'
  if (r.startsWith('host/storage/')) return 'storage'
  if (r.startsWith('host/memory/')) return 'memory'
  if (r.startsWith('host/prompt/')) return 'prompt'
  if (r.startsWith('host/snapshot/')) return 'snapshot'
  if (r.startsWith('host/distill/')) return 'distill'
  if (r.startsWith('host/http/')) return 'http'
  if (r.startsWith('host/app/')) return 'app'
  if (r === 'index.ts') return 'app'
  if (r === 'config.ts' || r.startsWith('host/doctor') || r.startsWith('host/settings-overrides')) return 'support'
  if (r.startsWith('client/')) return 'client'
  return undefined
}

const ALLOWED: Record<Zone, readonly Zone[]> = {
  shared: ['shared'],
  storage: ['shared', 'storage'],
  memory: ['shared', 'storage', 'memory'],
  prompt: ['shared', 'memory', 'prompt'],
  snapshot: ['shared', 'storage', 'memory', 'snapshot'],
  distill: ['shared', 'memory', 'distill'],
  support: ['shared', 'snapshot', 'support'],
  http: ['shared', 'storage', 'memory', 'prompt', 'snapshot', 'distill', 'support', 'http'],
  app: ['shared', 'storage', 'memory', 'prompt', 'snapshot', 'distill', 'support', 'http', 'app'],
  client: ['shared', 'client'],
}

function importSpecifiers(text: string): string[] {
  const specs = new Set<string>()
  // import ... from 'x' / export ... from 'x'（含跨行与 import type）
  for (const m of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) specs.add(m[1]!)
  // 副作用 import 'x'
  for (const m of text.matchAll(/\bimport\s+['"]([^'"]+)['"]/g)) specs.add(m[1]!)
  // 动态 import('x')
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]!)
  return [...specs]
}

interface SourceFile {
  rel: string
  zone: Zone | undefined
  text: string
  imports: { spec: string; target?: string }[]
}

async function loadSourceGraph(): Promise<SourceFile[]> {
  const names = await readdir(SRC, { recursive: true })
  const all = new Set(names.map((n) => n.replace(/\\/g, '/')))
  const files = [...all].filter((n) => n.endsWith('.ts') || n.endsWith('.tsx')).sort()
  const out: SourceFile[] = []
  for (const rel of files) {
    const text = await readFile(join(SRC, rel), 'utf8')
    const imports: { spec: string; target?: string }[] = []
    for (const spec of importSpecifiers(text)) {
      if (!spec.startsWith('.')) continue
      const base = posix.normalize(posix.join(posix.dirname(rel), spec)).replace(/\.js$/, '')
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
      const target = candidates.find((c) => all.has(c))
      imports.push(target ? { spec, target } : { spec })
    }
    out.push({ rel, zone: zoneOf(rel), text, imports })
  }
  return out
}

test('架构守卫：分层依赖方向（不得反向依赖上层）', async () => {
  const files = await loadSourceGraph()
  const offenders: string[] = []
  for (const file of files) {
    const from = file.zone
    if (!from) {
      offenders.push(`${file.rel}: 未归入任何分层（请更新 test/architecture.spec.ts 的 zoneOf）`)
      continue
    }
    for (const imp of file.imports) {
      if (!imp.target) {
        offenders.push(`${file.rel} -> ${imp.spec}: 相对导入解析不到 src 内的源文件`)
        continue
      }
      const to = zoneOf(imp.target)
      if (!to) {
        offenders.push(`${file.rel} -> ${imp.target}: 目标未归入分层`)
        continue
      }
      if (!ALLOWED[from].includes(to)) {
        offenders.push(`${file.rel}（${from}）-> ${imp.target}（${to}）: ${from} 不允许依赖 ${to}`)
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'src 内的相对导入违反了 docs/ARCHITECTURE.md 的分层依赖矩阵：\n' + offenders.join('\n'),
  )
})

test('架构守卫：src 内不存在循环依赖', async () => {
  const files = await loadSourceGraph()
  const graph = new Map<string, string[]>()
  for (const file of files) {
    graph.set(
      file.rel,
      file.imports.map((i) => i.target).filter((t): t is string => Boolean(t)),
    )
  }
  const state = new Map<string, number>()
  const stack: string[] = []
  const visit = (node: string): string[] | undefined => {
    state.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      const s = state.get(next) ?? 0
      if (s === 1) {
        const at = stack.indexOf(next)
        return [...stack.slice(at), next]
      }
      if (s === 0) {
        const found = visit(next)
        if (found) return found
      }
    }
    stack.pop()
    state.set(node, 2)
    return undefined
  }
  let cycle: string[] | undefined
  for (const node of graph.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      cycle = visit(node)
      if (cycle) break
    }
  }
  assert.equal(cycle, undefined, `存在循环依赖：${(cycle ?? []).join(' → ')}`)
})

test('架构守卫：只有存储层（与 doctor）可以直接访问 node:sqlite', async () => {
  const files = await loadSourceGraph()
  const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  const offenders: string[] = []
  for (const file of files) {
    const rel = file.rel.replace(/\\/g, '/')
    if (rel.startsWith('host/storage/') || rel === 'host/doctor.ts') continue
    if (stripComments(file.text).includes('node:sqlite')) offenders.push(rel)
  }
  assert.deepEqual(
    offenders,
    [],
    'SQLite 访问应封在 src/host/storage/ 里；只有 host/doctor.ts 作为诊断例外：\n' + offenders.join('\n'),
  )
})

test('架构守卫：客户端不直接依赖 Node 内建模块', async () => {
  const files = await loadSourceGraph()
  const offenders: string[] = []
  for (const file of files) {
    if (file.zone !== 'client') continue
    for (const spec of importSpecifiers(file.text)) {
      if (spec.startsWith('node:')) offenders.push(`${file.rel} -> ${spec}`)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'src/client 只能依赖 shared/client 与浏览器可用的 npm 包：\n' + offenders.join('\n'),
  )
})

// ─────────────────────────────────────────────────────────────────────────────
// v0.6.20 二轮解耦：控制面业务下沉守卫
// ─────────────────────────────────────────────────────────────────────────────

test('架构守卫：HTTP handlers 不得直接取数据库或内嵌 SQL', async () => {
  const files = await loadSourceGraph()
  const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  const sqlKeyword = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/
  const offenders: string[] = []
  for (const file of files) {
    const rel = file.rel.replace(/\\/g, '/')
    if (!rel.startsWith('host/http/handlers/')) continue
    const code = stripComments(file.text)
    if (/\bdeps\s*\.\s*db\s*\(/.test(code) || /\bctx\s*\.\s*db\b/.test(code)) {
      offenders.push(`${rel}: 直接读取数据库（应委托 memory/console/** 领域服务）`)
    }
    const sql = code.match(sqlKeyword)
    if (sql) offenders.push(`${rel}: 出现 SQL 关键字 ${sql[1]}（应下沉到领域层或存储层）`)
  }
  assert.deepEqual(
    offenders,
    [],
    'HTTP handler 只负责解析请求与包装响应，数据库访问与业务判断属于 memory/console/**：\n' +
      offenders.join('\n'),
  )
})

test('架构守卫：HTTP handlers 只能经 memory/console 领域服务访问业务', async () => {
  const files = await loadSourceGraph()
  const offenders: string[] = []
  for (const file of files) {
    const rel = file.rel.replace(/\\/g, '/')
    if (!rel.startsWith('host/http/handlers/')) continue
    for (const imp of file.imports) {
      const target = imp.target?.replace(/\\/g, '/')
      if (!target) continue // 解析不到源文件的相对导入已由分层方向守卫报错
      if (target.startsWith('host/http/') || target.startsWith('shared/')) continue
      if (target.startsWith('host/memory/console/')) continue
      if (target === 'host/settings-overrides.ts' || target.startsWith('host/doctor')) continue
      offenders.push(`${rel} -> ${target}: handlers 不允许绕过领域服务直接 import ${target}`)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'HTTP handlers 的业务读写只能调 memory/console/** 的领域函数（或 deps 里的服务方法）；' +
      '存储/快照/蒸馏/提示词/其它 memory 模块属于下层，不得被 handler 直接 import：\n' +
      offenders.join('\n'),
  )
})
