import { createIdempotencyKey } from '@dev-ops/api-client'

import type { BusinessCommandContext } from './command.ts'
import type { LocalCommit } from './git.ts'
import { formatWorkItemRef, type TrackedBinding } from './work-binding.ts'

/** `devops work` 关心的统一事项快照。 */
export interface WorkItemSnapshot {
  id: string
  ref: string
  number: number
  type: 'feature' | 'bug' | 'chore'
  title: string
  status: 'todo' | 'in_progress' | 'in_review' | 'done' | 'cancelled'
  version: number
  projectId: string
  attachmentCount: number
  verificationCount: number
  linkedCommitShas: string[]
}

/** 当前绑定下尚未完成的追踪步骤；hooks 用 `blocking` 决定是否阻止编码助手结束。 */
export interface WorkGap {
  code: string
  blocking: boolean
  message: string
}

/** 本地提交及其推送、关联情况。 */
export interface WorkCommitView extends LocalCommit {
  isPushed: boolean
  isLinked: boolean
}

/** 写请求统一生成幂等键，允许 `--idempotency-key` 覆盖。 */
export function workWriteOptions(business: BusinessCommandContext): { idempotencyKey: string } {
  return { idempotencyKey: business.globals.idempotencyKey ?? createIdempotencyKey() }
}

/**
 * 读取统一事项并提取 `devops work` 所需快照。
 * @param business 已认证的客户端上下文。
 * @param itemId 事项标识。
 * @returns 事项快照。
 */
export async function fetchWorkItem(business: BusinessCommandContext, itemId: string): Promise<WorkItemSnapshot> {
  const { data } = await business.client.getWorkItem(itemId)
  return {
    id: data.id,
    ref: formatWorkItemRef(data.number),
    number: data.number,
    type: data.type,
    title: data.title,
    status: data.status,
    version: data.version,
    projectId: data.projectId,
    attachmentCount: data.attachments.length,
    verificationCount: data.verifications.length,
    linkedCommitShas: data.linkedCodeReferences
      .filter((reference) => reference.objectType === 'commit')
      .map((reference) => reference.remoteId),
  }
}

/**
 * 判断本地提交是否已关联到事项；平台保存的可能是完整或缩写 SHA。
 * @param sha 本地完整 SHA。
 * @param linkedShas 事项已关联的提交标识。
 */
export function isCommitLinked(sha: string, linkedShas: readonly string[]): boolean {
  return linkedShas.some((linked) => linked.length >= 7 && sha.startsWith(linked.toLowerCase()))
}

/** 计算交付缺项所需的输入。 */
export interface WorkGapInput {
  binding: TrackedBinding
  item: WorkItemSnapshot
  commits: WorkCommitView[]
  dirtyFiles: string[]
  head: string
}

/**
 * 根据事项与本地真实 Git 状态计算尚未完成的记录步骤。
 * @param input 绑定、事项快照、本地提交与未提交文件。
 * @returns 缺项列表；`blocking` 为 true 的缺项会让 Stop hook 要求编码助手补完。
 * @remarks 仅对已推送未关联提交、新 commit 未回写及未开工状态强阻塞；未提交文件改动只给提示，避免中途提问被反复拦下。
 */
export function computeWorkGaps(input: WorkGapInput): WorkGap[] {
  const { binding, item, commits, dirtyFiles, head } = input
  const gaps: WorkGap[] = []
  if (item.status === 'todo') {
    gaps.push({
      code: 'NOT_STARTED',
      blocking: true,
      message: `${item.ref} 仍是待办，运行 devops work start ${item.ref} 流转为进行中`,
    })
  }
  const unlinked = commits.filter((commit) => commit.isPushed && !commit.isLinked)
  if (unlinked.length > 0) {
    gaps.push({
      code: 'UNLINKED_COMMITS',
      blocking: true,
      message: `${unlinked.length} 个已推送提交未关联到 ${item.ref}，运行 devops work link 或 devops work submit`,
    })
  }
  const hasUnreportedCommits = commits.length > 0 && binding.reported?.head !== head
  if (hasUnreportedCommits) {
    gaps.push({
      code: 'UNREPORTED_COMMITS',
      blocking: true,
      message: `有新提交尚未回写到 ${item.ref}：完成阶段工作运行 devops work submit --summary "..." 提交记录与截图；仍在推进时运行 devops work log "..." 记录进展`,
    })
  }
  if (dirtyFiles.length > 0) {
    gaps.push({
      code: 'DIRTY_WORKTREE',
      blocking: false,
      message: `工作区有 ${dirtyFiles.length} 个未提交改动；提交并完成验证后请运行 devops work submit 回写`,
    })
  }
  return gaps
}
