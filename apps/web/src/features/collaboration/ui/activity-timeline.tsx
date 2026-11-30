import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { formatDateTime } from '@/shared/lib/format'
import { TimelineListSkeleton } from '@/shared/ui/page-skeleton'
import { activitiesQueryOptions, type CollabTarget } from '../api/queries'

const ACTION_LABELS: Record<string, string> = {
  work_item_created: '创建事项',
  work_item_updated: '更新事项',
  work_item_started: '开始处理',
  verification_submitted: '提交验证并进入待验收',
  verification_draft_added: '补充验证草稿',
  work_item_approved: '验收通过',
  work_item_rejected: '打回修改',
  work_item_reopened: '重新打开',
  work_item_cancelled: '取消事项',
  work_item_restored: '恢复事项',
  work_item_linked: '关联事项',
  work_item_unlinked: '解除事项关联',
  attachment_uploaded: '上传附件',
  attachment_removed: '删除附件',
  code_reference_added: '添加代码引用',
  code_reference_replaced: '编辑代码引用',
  code_reference_removed: '移除代码引用',
  // 保留历史需求与 Bug 迁移前的操作记录文案
  requirement_created: '创建需求',
  development_started: '开始开发',
  requirement_collaborators_changed: '调整协作人员',
  bug_collaborators_changed: '调整 Bug 协作人员',
  requirement_updated: '更新需求',
  test_submitted: '提测',
  test_started: '开始测试',
  test_withdrawn: '撤回测试',
  test_returned: '退回开发',
  test_passed: '测试通过',
  development_reopened: '重新开发',
  requirement_cancelled: '取消需求',
  requirement_restored: '恢复需求',
  bug_created: '创建 Bug',
  bug_updated: '更新 Bug',
  fix_started: '开始修复',
  regression_submitted: '提交回归',
  regression_withdrawn: '撤回回归',
  regression_passed: '回归通过',
  regression_failed: '回归失败',
  bug_closed: '关闭 Bug',
  bug_reopened: '重开 Bug',
  requirement_linked: '关联需求',
  requirement_unlinked: '移除需求关联',
}

/**
 * 事项操作记录时间线。
 * @param props 协作目标类型与事项 ID。
 * @returns 按时间倒序展示的操作记录列表。
 */
export function ActivityTimeline({ target, targetId }: { target: CollabTarget; targetId: string }) {
  const query = useQuery(activitiesQueryOptions(target, targetId))
  if (query.isPending) return <TimelineListSkeleton rows={3} label="活动加载中" />
  if (query.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        活动加载失败。
      </p>
    )
  const activities = query.data.data.items
  if (activities.length === 0) return <p className="text-sm text-muted-foreground">暂无操作记录。</p>
  return (
    <ol className="relative space-y-4 border-l pl-4">
      {activities.map((activity) => (
        <li key={activity.id} className="space-y-1">
          <p className="text-sm">{ACTION_LABELS[activity.action] ?? activity.action}</p>
          <p className="text-xs text-muted-foreground">
            {formatDateTime(activity.createdAt)}
            {activity.viaBotId && (
              <>
                {' '}
                · <Link to={`/capabilities/bots/${activity.viaBotId}`}>经由 Bot</Link>
              </>
            )}
          </p>
          {activity.note && <p className="text-sm text-muted-foreground">{activity.note}</p>}
          {activity.reason && <p className="text-sm text-muted-foreground">原因：{activity.reason}</p>}
        </li>
      ))}
    </ol>
  )
}
