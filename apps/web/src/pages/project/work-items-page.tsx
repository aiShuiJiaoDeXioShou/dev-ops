import { useParams } from 'react-router'
import { WorkItemList } from '@/features/work-items/ui/work-item-list'

/**
 * 项目统一事项页；把需求、Bug 与杂项合并在单一工作区列表与右侧详情浮层中。
 * @returns 事项工作区主界面。
 */
export function Component() {
  const { projectId = '' } = useParams()
  return (
    <div className="project-tab-panel">
      <WorkItemList projectId={projectId} />
    </div>
  )
}

export default Component
