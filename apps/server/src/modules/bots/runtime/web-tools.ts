import { fetchBotPublicPage } from './public-page.ts'

/**
 * 读取公开网页正文（内置 SSRF 公网 IP 固定校验）。
 * @param url 公开 HTTP/HTTPS 网页地址。
 * @param signal 取消或超时信号。
 * @returns 页面标题与纯文本摘要。
 */
export async function executeWebFetch(url: string, signal: AbortSignal): Promise<{ title: string; content: string }> {
  return fetchBotPublicPage(url, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
}

/**
 * 通过公开搜索结果页检索互联网公开信息，仅提取纯文本摘要，不依赖外部密钥。
 * @param query 搜索关键词。
 * @param signal 取消或超时信号。
 * @returns 精简后的纯文本搜索摘要。
 */
export async function executeWebSearch(
  query: string,
  signal: AbortSignal,
): Promise<{ query: string; snippet: string }> {
  const cleaned = query.trim().slice(0, 200)
  if (!cleaned) throw new Error('搜索关键词不能为空')
  const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleaned)}`
  const page = await fetchBotPublicPage(searchUrl, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
  return {
    query: cleaned,
    snippet: page.content.slice(0, 8_000),
  }
}
