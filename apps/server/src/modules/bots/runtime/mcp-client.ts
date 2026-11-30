import {
  createMcpToolName,
  McpClient,
  normalizeMcpInputSchema,
  StreamableHttpTransport,
  toLlmContent,
  type McpFetch,
  type Tool as McpToolDef,
} from '@earendil-works/pi-mcp'
import { redactChatContent } from './content.ts'

export interface BotMcpServerConfig {
  name: string
  url: string
  headers: Record<string, string>
  exposure: 'direct' | 'deferred'
}

export interface DiscoveredMcpTool {
  toolName: string
  serverName: string
  remoteName: string
  description: string
  parameters: Record<string, unknown>
  readOnly: boolean
  execute(args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }>
}

export interface McpRuntimeSession {
  tools: DiscoveredMcpTool[]
  close(): Promise<void>
}

async function connectMcpClient(server: BotMcpServerConfig, fetcher: McpFetch, signal: AbortSignal) {
  signal.throwIfAborted()
  const transport = new StreamableHttpTransport({
    url: server.url,
    headers: server.headers,
    fetch: fetcher,
  })
  const client = new McpClient({
    name: 'devops-grokbot',
    version: '1.0.0',
    requestTimeoutMs: 15_000,
  })
  await client.connect(transport)
  return client
}

/**
 * 测试远程 MCP 服务连通性并统计其暴露的工具数量。
 * @param server 已解密凭据的远程 MCP 配置。
 * @param fetcher 公网 HTTPS 安全传输函数。
 * @returns 可发现的工具数量。
 */
export async function countMcpTools(server: BotMcpServerConfig, fetcher: McpFetch): Promise<number> {
  const signal = AbortSignal.timeout(15_000)
  const client = await connectMcpClient(server, fetcher, signal)
  try {
    const tools = await client.listTools({ signal })
    return tools.length
  } finally {
    await client.close().catch(() => undefined)
  }
}

function summarizeMcpOutput(result: Awaited<ReturnType<McpClient['callTool']>>): { text: string; isError: boolean } {
  const blocks = toLlmContent(result)
  const parts = blocks
    .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
    .join('\n')
    .trim()
  const safe = redactChatContent(parts || (result.isError ? 'MCP 工具执行失败' : 'MCP 工具执行完成'))
  return {
    text: safe.slice(0, 16_000),
    isError: Boolean(result.isError),
  }
}

/**
 * 为单次 Bot 运行连接已授权的远程 MCP 服务并汇总可执行工具。
 * @param servers 当前 Bot 授权的远程 MCP 配置列表。
 * @param fetcher 公网 HTTPS 安全传输函数。
 * @param signal 运行取消信号。
 * @returns 工具集合与结束清理句柄。
 */
export async function openMcpToolSession(
  servers: readonly BotMcpServerConfig[],
  fetcher: McpFetch,
  signal: AbortSignal,
): Promise<McpRuntimeSession> {
  if (servers.length === 0) return { tools: [], close: async () => undefined }
  const clients: McpClient[] = []
  const tools: DiscoveredMcpTool[] = []

  const settled = await Promise.allSettled(
    servers.map(async (server) => {
      const connectSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      const client = await connectMcpClient(server, fetcher, connectSignal)
      clients.push(client)
      const remoteTools = await client.listTools({ signal: connectSignal })
      return { server, client, remoteTools }
    }),
  )

  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue
    const { server, client, remoteTools } = outcome.value
    for (const remote of remoteTools as McpToolDef[]) {
      const toolName = createMcpToolName(server.name, remote.name)
      const parameters = normalizeMcpInputSchema(remote.inputSchema) as Record<string, unknown>
      const readOnly = remote.annotations?.readOnlyHint === true
      tools.push({
        toolName,
        serverName: server.name,
        remoteName: remote.name,
        description: `[MCP:${server.name}] ${remote.description ?? remote.name}`,
        parameters,
        readOnly,
        async execute(args, callSignal) {
          const response = await client.callTool(remote.name, args, {
            signal: AbortSignal.any([callSignal, AbortSignal.timeout(30_000)]),
          })
          return summarizeMcpOutput(response)
        },
      })
    }
  }

  return {
    tools,
    async close() {
      await Promise.allSettled(clients.map((client) => client.close()))
    },
  }
}
