import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from '../../../platform/database/client.ts'
import { skillVersion } from '../../knowledge/knowledge.tables.ts'
import type { BotSkillVersion } from '../bots.skills.ts'
import { redactChatContent } from './content.ts'

export interface RuntimeSkillResource {
  id: string
  identifier: string
  name: string
  summary: string
  body: string
}

/**
 * 加载本次运行已锁定的团队技能正文资源，供系统提示词索引与 `read_skill` 按需展开。
 * @param db 执行服务数据库。
 * @param teamId 运行所在团队。
 * @param versions 入队时快照的技能版本清单。
 * @returns 脱敏且限长的团队技能资源列表。
 */
export async function readRuntimeSkills(
  db: Database,
  teamId: string,
  versions: readonly BotSkillVersion[],
): Promise<RuntimeSkillResource[]> {
  const available = versions.filter(({ status }) => status === 'available')
  const ids = available.flatMap(({ versionId }) => (versionId ? [versionId] : []))
  if (ids.length === 0) return []

  const rows = await db
    .select({ id: skillVersion.id, skillId: skillVersion.skill_id, body: skillVersion.content })
    .from(skillVersion)
    .where(and(eq(skillVersion.team_id, teamId), inArray(skillVersion.id, ids)))
  const byId = new Map(rows.map((row) => [row.id, row]))

  return available.flatMap((item) => {
    const row = item.versionId ? byId.get(item.versionId) : undefined
    if (!row || row.skillId !== item.skillId) return []
    return [
      {
        id: item.skillId,
        identifier: item.identifier,
        name: item.name,
        summary: item.summary,
        body: redactChatContent(row.body).slice(0, 60_000),
      },
    ]
  })
}
