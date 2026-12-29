import type { InstalledSkillDto } from '../../shared/console-api.js'

/** 把宿主技能来源翻成用户能读懂的小标签。 */
export function sourceLabel(source: string): string {
  switch (source) {
    case 'bundled':
      return '内置'
    case 'profile':
      return '用户级'
    case 'project':
      return '项目级'
    case 'plugin':
      return '插件提供'
    case 'runtime':
      return '运行时'
    case '':
      return '来源未知'
    default:
      return source
  }
}

export function findInstalledSkill(
  items: readonly InstalledSkillDto[],
  skillId: string,
): InstalledSkillDto | undefined {
  return items.find((item) => item.skillId === skillId)
}
