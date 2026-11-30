/** 常见密钥、令牌与私钥格式正则，用于防止敏感凭据落库或流式泄露。 */
const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/u,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/u,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bAIza[0-9A-Za-z_-]{35}\b/u,
  /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/u,
  /\bdevops_(?:pat|agent|run)_[A-Za-z0-9_-]{16,}\b/u,
  /\bBearer\s+[A-Za-z0-9._-]{24,}\b/iu,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/@]+:[^@\s/]+@/iu,
]

/**
 * 检测文本是否包含疑似明文密钥、私钥或连接串凭据。
 * @param text 待检测文本。
 * @returns 命中凭据规则时返回 true。
 */
export function containsCredential(text: string): boolean {
  if (!text) return false
  return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * 将可能含凭据的聊天内容替换为固定说明，避免敏感值写入数据库。
 * @param text 用户或模型输出的原文。
 * @returns 可落库的文本，不返回发现的凭据。
 */
export function redactChatContent(text: string): string {
  return containsCredential(text) ? '[内容含疑似凭据，已隐藏]' : text
}

/**
 * 检测记忆、任务摘要等必须拒绝落库的正文是否含凭据样式。
 * @param text 用户或模型提交的正文。
 * @returns 是否匹配凭据检测规则。
 */
export function hasChatCredential(text: string): boolean {
  return containsCredential(text)
}

/**
 * 脱敏对象或字符串中的疑似凭据，用于审批参数与工具记录落库。
 * @param value 任意 JSON 兼容值。
 * @returns 已脱敏副本。
 */
export function redactJsonSecrets(value: unknown): unknown {
  if (typeof value === 'string') return redactChatContent(value)
  if (Array.isArray(value)) return value.map((item) => redactJsonSecrets(item))
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (/(?:token|secret|password|apikey|api_key|authorization|private_key)/iu.test(key)) {
        output[key] = '[已隐藏]'
      } else {
        output[key] = redactJsonSecrets(item)
      }
    }
    return output
  }
  return value
}
