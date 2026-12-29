import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { InstalledSkillDto, SkillBindingDto } from '../../shared/console-api.js'
import { Modal, SearchIcon } from '../ui.js'
import { sourceLabel } from './skill-meta.js'

export interface SkillPickerProps {
  query: string
  bound: readonly SkillBindingDto[]
  catalog: readonly InstalledSkillDto[]
  available: boolean
  busy: boolean
  onQuery: (value: string) => void
  onPick: (skill: InstalledSkillDto) => void
  onClose: () => void
}

function matches(skill: InstalledSkillDto, query: string): boolean {
  if (query === '') return true
  const haystack = [
    skill.skillId,
    skill.description,
    skill.whenToUse,
    skill.source,
    sourceLabel(skill.source),
  ]
    .join('\n')
    .toLowerCase()
  return haystack.includes(query.trim().toLowerCase())
}

/** 从 DSH 已经安装的技能库里挑一个，绑定给当前 Agent。 */
export function SkillPicker(props: SkillPickerProps): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const boundIds = useMemo(
    () => new Set(props.bound.map((item) => item.skillId)),
    [props.bound],
  )
  const filtered = useMemo(
    () => props.catalog.filter((skill) => matches(skill, props.query)),
    [props.catalog, props.query],
  )

  return (
    <Modal title='添加技能' onClose={props.onClose} actions={<button className='dsm-btn' onClick={props.onClose}>关闭</button>}>
      <p className='dsm-skill-pick-lead'>
        从 DSH 已经安装的技能库里挑一个，绑定给当前 Agent。
        绑定后的技能会进入这个 Agent 的系统提示，并立刻对之后的对话生效。
      </p>
      {!props.available ? (
        <p className='dsm-skill-pick-empty'>
          当前宿主没有提供已安装技能目录。这通常说明 DSH 版本太旧，或技能服务没有启动——已经绑定过的技能仍然可以在这里管理。
        </p>
      ) : (
        <>
          <div className='dsm-skill-pick-search'>
            <SearchIcon />
            <input
              ref={inputRef}
              className='dsm-input dsm-input--sm dsm-skill-pick-input'
              value={props.query}
              placeholder='搜索技能名称、用途或来源…'
              onChange={(event) => props.onQuery(event.target.value)}
            />
            <span className='dsm-caption'>{props.catalog.length} 个已安装</span>
          </div>
          {filtered.length === 0 ? (
            <p className='dsm-skill-pick-empty'>
              {props.query.trim() === '' ? '这个宿主里还没有安装任何技能。' : `没有找到和「${props.query.trim()}」匹配的技能。`}
            </p>
          ) : (
            <div className='dsm-skill-pick-list'>
              {filtered.map((skill) => {
                const added = boundIds.has(skill.skillId)
                const label = sourceLabel(skill.source)
                return (
                  <button
                    key={skill.skillId}
                    type='button'
                    className='dsm-skill-pick-item'
                    disabled={added || props.busy}
                    onClick={() => props.onPick(skill)}
                    title={added ? '已绑定' : `绑定 ${skill.skillId}`}
                  >
                    <span className='dsm-skill-pick-badge'>{label}</span>
                    <span className='dsm-skill-pick-copy'>
                      <span className='dsm-skill-pick-name'>{skill.skillId}</span>
                      <span className='dsm-skill-pick-desc'>
                        {skill.description || skill.whenToUse || '这个技能没有提供说明。'}
                      </span>
                    </span>
                    <span className={added ? 'dsm-skill-pick-action dsm-skill-pick-action--added' : 'dsm-skill-pick-action'}>
                      {added ? '已添加' : '添加'}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
