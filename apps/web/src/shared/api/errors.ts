import { RequestError } from '@dev-ops/api-client'

const BUSINESS_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: '登录状态已失效，请重新登录。',
  FORBIDDEN: '当前角色无权执行该操作。',
  NOT_FOUND: '请求的记录不存在或已不可用。',
  VALIDATION_ERROR: '提交内容不合法，请检查后重试。',
  PRECONDITION_FAILED: '当前状态不允许该操作，请刷新后重试。',
  VERSION_CONFLICT: '记录已被其他人更新，请刷新后重试。',
  DUPLICATE_RELATION: '该关联已存在。',
  LAST_ADMIN_PROTECTED: '至少保留一位正常管理员。',
  IDEMPOTENCY_CONFLICT: '请求已处理，请刷新后查看结果。',
  INVALID_TRANSITION: '当前状态不允许该操作。',
  PASSWORD_INVALID: '登录密码错误，请重试。',
  RATE_LIMITED: '操作过于频繁，请稍后再试。',
  CREDENTIAL_UNAVAILABLE: '凭据已撤销或已过期。',
  GITHUB_ACCOUNT_REQUIRED: '请绑定或重新授权你的 GitHub 账号。',
  GITHUB_REPOSITORY_FORBIDDEN: '你的 GitHub 账号缺少此仓库所需的权限。',
  BOT_MODEL_CONNECTION_UNAVAILABLE: '所选模型连接不可用，请检查连接或重新选择。',
  BOT_MODEL_NOT_IN_CATALOG: '所选模型不可用，请从模型目录重新选择。',
  BOT_NOT_FOUND: '智能体不存在或已被删除。',
  BOT_CHAT_NOT_FOUND: '会话不存在、无权访问或已被删除。',
  BOT_NO_RECEIVER: '当前消息没有可响应的智能体，请 @ 指定一位群内智能体或设置默认响应智能体。',
  BOT_APPROVAL_NOT_FOUND: '审批记录不存在或无权查看。',
  BOT_APPROVAL_STATE_CONFLICT: '该审批已处理或已过期，请刷新查看最新状态。',
  BOT_ROUTINE_NOT_FOUND: '自动化任务不存在或已被删除。',
  BOT_ROUTINE_INVALID: '自动化任务配置不合法，请检查触发条件或 Cron 表达式。',
  BOT_CONTEXT_TOO_LARGE: '当前上下文已超出模型长度限制，请点击「新上下文」开启新一轮对话。',
  BOT_BUDGET_EXHAUSTED: '当前团队本月智能体预算已耗尽，请联系管理员调整预算。',
  BOT_RUN_BUSY: '该会话当前已有运行中的任务，请稍后再试。',
  BOT_RUN_STATE_CONFLICT: '运行状态已变更，无法重复执行该操作。',
  BOT_MEMORY_LIMIT: '该智能体的长期记忆条数已达上限，请先清理旧记忆。',
  BOT_MEMORY_SECRET: '记忆内容包含疑似密钥或凭据，已阻止保存。',
}

function botUnavailableMessage(data: unknown) {
  const reason = data && typeof data === 'object' && 'reason' in data ? data.reason : undefined
  switch (reason) {
    case 'disabled':
      return '智能体已停用，请启用后重试。'
    case 'model_unbound':
      return '智能体尚未绑定模型，请联系团队管理员配置模型连接并绑定模型。'
    case 'model_unavailable':
      return '智能体绑定的模型不可用，请联系团队管理员检查模型连接。'
    case 'worker_offline':
      return 'Bot 执行服务离线，请在服务恢复后重试。'
    default:
      return '智能体暂时无法运行，请检查智能体配置与执行服务状态。'
  }
}

/** 将请求错误转成安全、可展示的说明与请求标识。 */
export function describeRequestError(error: unknown): { description: string; requestId: string | null } {
  if (error instanceof RequestError) {
    if (error.serverCode === 'BOT_UNAVAILABLE') {
      return { description: botUnavailableMessage(error.data), requestId: error.requestId }
    }
    const mapped = error.serverCode ? BUSINESS_MESSAGES[error.serverCode] : undefined
    // 参数校验保留服务端的具体字段原因；其他业务码继续使用稳定的本地说明。
    const serverMessage = error.message.trim()
    const description =
      error.serverCode === 'VALIDATION_ERROR' && serverMessage
        ? serverMessage
        : (mapped ?? serverMessage ?? '请求失败，请稍后重试。')
    return { description, requestId: error.requestId }
  }
  return { description: '请求失败，请检查网络后重试。', requestId: null }
}
