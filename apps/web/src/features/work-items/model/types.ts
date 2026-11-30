import type { ApiQuery, ApiSuccessData } from '@dev-ops/api-client'

/** 统一事项列表响应体。 */
export type WorkItemListResponse = ApiSuccessData<'/api/v1/projects/{projectId}/work-items', 'get'>

/** 统一事项列表单行摘要。 */
export type WorkItemListItem = WorkItemListResponse['items'][number]

/** 统一事项列表各维度计数。 */
export type WorkItemCounts = WorkItemListResponse['counts']

/** 统一事项详情数据。 */
export type WorkItemDetail = ApiSuccessData<'/api/v1/work-items/{workItemId}', 'get'>

/** 事项验证轮次记录。 */
export type WorkItemVerification = WorkItemDetail['verifications'][number]

/** 事项清单条目。 */
export type WorkItemChecklistItem = WorkItemDetail['checklist'][number]

/** 事项类型。 */
export type WorkItemType = WorkItemListItem['type']

/** 事项状态。 */
export type WorkItemStatus = WorkItemListItem['status']

/** 验证检查项结果状态。 */
export type VerificationCheckStatus = WorkItemVerification['checks'][number]['status']

/** 列表查询参数类型。 */
export type WorkItemListQuery = NonNullable<ApiQuery<'/api/v1/projects/{projectId}/work-items', 'get'>>
