/**
 * dsh-shared-memories — 规则与人格：注入文本预览（client/rules/prompt-preview.tsx）
 * ---------------------------------------------------------------------------
 * 把真正会注入给模型的 Markdown 预览成版式块：标题 / 导语 / 列表；文字一字不改。
 */

import type { ReactNode } from 'react'
import type { PersonaDoc } from '../../shared/console-api.js'
import { PERSONA_BEHAVIOUR_TONE, PERSONA_FLOOR_LINE, renderTraitLine } from '../../shared/persona-tone.js'

/* ── 注入文本渲染 ─────────────────────────────────────────────────────── */

/**
 * 预览"真正会注入给模型的文本"。
 *
 * 人格段直接复用 `shared/persona-tone.ts` 里那份常量与倾向格式化函数，
 * 与 `host/prompt/sections.ts` 的 `renderPersona` 是同一份来源——
 * 预览一旦比真实提示"更漂亮"，用户就会以为模型看到了他看不到的东西。
 * 这里**不出现年龄**：那个字段只存库、只随快照保存，不参与渲染。
 */
export function renderPersonaMarkdown(persona: PersonaDoc): string {
  const lines: string[] = []
  lines.push('## 当前人格')
  lines.push(PERSONA_FLOOR_LINE)
  lines.push(`- 称呼：${persona.name}`)
  lines.push(renderTraitLine(persona.traits))
  lines.push(...PERSONA_BEHAVIOUR_TONE)
  return lines.join('\n')
}

type PromptBlock =
  | { kind: 'title'; text: string }
  | { kind: 'lead'; text: string }
  | { kind: 'list'; items: string[] }

/**
 * 把注入用的 Markdown 拆成可读的版式块：标题 / 导语 / 列表。
 *
 * 只去掉 `## `、`- `、`**` 这些 Markdown 记号，文字本身一字不改——
 * 预览与 `host/prompt/sections.ts` 注入的内容仍是同一份字符串。
 */
function parsePromptDoc(text: string): PromptBlock[] {
  const blocks: PromptBlock[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+$/, '')
    if (line.trim() === '') continue
    if (line.startsWith('## ')) {
      blocks.push({ kind: 'title', text: line.slice(3).trim() })
      continue
    }
    if (line.startsWith('- ')) {
      const last = blocks[blocks.length - 1]
      if (last !== undefined && last.kind === 'list') {
        last.items.push(line.slice(2))
      } else {
        blocks.push({ kind: 'list', items: [line.slice(2)] })
      }
      continue
    }
    const last = blocks[blocks.length - 1]
    if (last !== undefined && last.kind === 'list') {
      last.items[last.items.length - 1] += `\n${line.trim()}`
      continue
    }
    if (last !== undefined && last.kind === 'lead') {
      last.text += `\n${line.trim()}`
      continue
    }
    blocks.push({ kind: 'lead', text: line.trim() })
  }
  return blocks
}

/** 只处理行内加粗 `**…**`，其余原样输出。 */
function renderPromptInline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={`b${index}`}>{part.slice(2, -2)}</strong>
    }
    return part
  })
}

/** 人格提示词的阅读视图：与注入文本同源，只是把 Markdown 记号换成了版式。 */
export function PersonaPrompt(props: { text: string }): ReactNode {
  return (
    <div className='dsm-doc'>
      {parsePromptDoc(props.text).map((block, index) => {
        if (block.kind === 'title') {
          return (
            <p key={`t${index}`} className='dsm-doc-title'>
              {block.text}
            </p>
          )
        }
        if (block.kind === 'lead') {
          return (
            <p key={`p${index}`} className='dsm-doc-lead'>
              {renderPromptInline(block.text)}
            </p>
          )
        }
        return (
          <ul key={`l${index}`} className='dsm-doc-list'>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderPromptInline(item)}</li>
            ))}
          </ul>
        )
      })}
    </div>
  )
}
