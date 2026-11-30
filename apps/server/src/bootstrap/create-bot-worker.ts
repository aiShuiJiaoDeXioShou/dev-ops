import { randomUUID } from 'node:crypto'
import type { AppConfig } from '../platform/config/env.ts'
import {
  heartbeatBotModelCatalog,
  publishBotModelCatalog,
  type BotModelCatalogEntry,
} from '../modules/bots/bots.catalog.ts'
import { createBotChatsService } from '../modules/bots/bots.chat.service.ts'
import { createBotRoutinesService } from '../modules/bots/bots.routines.service.ts'
import { claimBotRun, type BotRunRecord } from '../modules/bots/bots.run-queue.repository.ts'
import { executeClaimedBotRun, type ModelsFactory } from '../modules/bots/runtime/execute-run.ts'
import { runPendingBotLogin, type BotProviderLogin } from '../modules/bots/runtime/login-runner.ts'
import { listModelCatalog, loginProvider } from '../modules/bots/runtime/model-catalog.ts'
import { enqueueDueBotRoutines } from '../modules/bots/runtime/routine-scheduler.ts'
import type { BotRuntimeServices } from '../modules/bots/runtime/tool-types.ts'
import { createSecretCipher } from '../modules/configuration/configuration.crypto.ts'
import { createServices } from './create-services.ts'

type Log = (level: 'info' | 'error', message: string, context?: Record<string, unknown>) => void
const POLL_INTERVAL_MS = 1_000
const CATALOG_HEARTBEAT_INTERVAL_MS = 30_000

export interface CreateBotWorkerOptions {
  catalog?: readonly BotModelCatalogEntry[]
  login?: BotProviderLogin
  /** 测试可注入带 fauxProvider 的模型集合工厂，完全离线验证 Agent Loop。 */
  createModels?: ModelsFactory
}

/**
 * 组装云端 GrokBot 执行服务：直接持有一套平台领域服务实例（无内部 HTTP loopback），
 * 周期领取对话/子代理/审批恢复运行、处理 OAuth 登录、触发到期 Cron Routine 并维持模型目录心跳。
 * @param config 已校验的进程配置。
 * @param log 结构化日志函数，不输出模型正文或凭据。
 * @param options 模型目录、订阅登录入口与可选模型集合工厂。
 * @returns 启动、单轮领取、单轮定时调度和关闭函数。
 */
export function createBotWorker(config: AppConfig, log: Log, options: CreateBotWorkerOptions = {}) {
  const catalog = options.catalog === undefined ? listModelCatalog() : options.catalog
  const login = options.login === undefined ? loginProvider : options.login
  const services = createServices(config, (code) => log('error', 'Bot 数据库空闲连接异常', { code }), {
    log: (message, context) => log('info', message, context),
  })
  const db = services.database.db
  const botChats = createBotChatsService(db, services.attachments.getPolicy())
  const botRoutines = createBotRoutinesService(db, botChats)
  const runtimeServices: BotRuntimeServices = {
    db,
    projects: services.projects,
    requirements: services.requirements,
    bugs: services.bugs,
    code: services.code,
    pipeline: services.pipeline,
    delivery: services.delivery,
    knowledge: services.knowledge,
    storage: services.storage,
    routines: botRoutines,
  }

  const owner = randomUUID()
  const cipher = config.GIT_CREDENTIAL_ENCRYPTION_KEY ? createSecretCipher(config.GIT_CREDENTIAL_ENCRYPTION_KEY) : null
  const shutdown = new AbortController()
  const active = new Set<Promise<void>>()
  const limits = {
    global: config.BOT_GLOBAL_CONCURRENCY,
    perTeam: config.BOT_TEAM_CONCURRENCY,
    ttlSeconds: config.BOT_LEASE_TTL_SECONDS,
  }
  const onFailure = (run: BotRunRecord) =>
    log('error', 'Bot 执行失败', {
      runId: run.id,
      botId: run.bot_id,
      teamId: run.team_id,
      chatId: run.chat_id,
      runMode: run.run_mode,
    })

  let timer: NodeJS.Timeout | undefined
  let catalogTimer: NodeJS.Timeout | undefined
  let routineTimer: NodeJS.Timeout | undefined
  let routineJob: Promise<void> | undefined
  let catalogHeartbeat: Promise<void> | undefined
  let loginJob: Promise<void> | undefined
  let polling: Promise<void> | undefined
  let closing: Promise<void> | undefined

  async function claimAvailable() {
    while (!shutdown.signal.aborted && active.size < limits.global) {
      const run = await claimBotRun(db, owner, limits)
      if (!run) return
      log('info', 'Bot 运行已领取', {
        runId: run.id,
        teamId: run.team_id,
        botId: run.bot_id,
        chatId: run.chat_id,
        runMode: run.run_mode,
      })
      const running = executeClaimedBotRun(
        { config, services: runtimeServices, cipher, createModels: options.createModels, onFailure },
        run,
        shutdown.signal,
      )
        .catch(() => onFailure(run))
        .finally(() => {
          active.delete(running)
        })
      active.add(running)
    }
  }

  async function pollOnce() {
    polling ??= claimAvailable()
      .catch(() => log('error', 'Bot 队列领取失败', { workerId: owner }))
      .finally(() => {
        polling = undefined
      })
    await polling
  }

  function pollLogin() {
    if (loginJob || shutdown.signal.aborted || !login || !cipher) return
    loginJob = runPendingBotLogin(db, owner, login, cipher, shutdown.signal)
      .then(() => undefined)
      .catch(() => log('error', 'Bot 订阅登录领取或持久化失败', { workerId: owner }))
      .finally(() => {
        loginJob = undefined
      })
  }

  async function pollRoutinesOnce() {
    if (routineJob || shutdown.signal.aborted) return
    routineJob = enqueueDueBotRoutines(db)
      .then((ids) => {
        if (ids.length > 0) {
          log('info', '到期 Cron 自动化任务已入队', { count: ids.length })
          void pollOnce()
        }
      })
      .catch(() => log('error', 'Bot 定时自动化任务调度失败', { workerId: owner }))
      .finally(() => {
        routineJob = undefined
      })
    await routineJob
  }

  function reportOnline() {
    if (catalogHeartbeat || shutdown.signal.aborted) return
    catalogHeartbeat = heartbeatBotModelCatalog(db)
      .catch(() => log('error', 'Bot 模型目录心跳失败', { workerId: owner }))
      .finally(() => {
        catalogHeartbeat = undefined
      })
  }

  return {
    /** 验证连接、上报模型目录并开启运行/登录/Cron 调度轮询。 */
    async start() {
      await services.database.check()
      if (shutdown.signal.aborted || timer) return
      if (catalog.length > 0) {
        await publishBotModelCatalog(db, catalog)
        catalogTimer = setInterval(reportOnline, CATALOG_HEARTBEAT_INTERVAL_MS)
      }
      timer = setInterval(() => {
        void pollOnce()
        pollLogin()
      }, POLL_INTERVAL_MS)
      routineTimer = setInterval(() => {
        void pollRoutinesOnce()
      }, config.BOT_ROUTINE_POLL_SECONDS * 1_000)
      pollLogin()
      await pollRoutinesOnce()
      await pollOnce()
      log('info', '云端 GrokBot 执行服务已启动', { workerId: owner, ...limits })
    },
    /** 立即领取当前可执行运行，主要用于测试与运维排查。 */
    pollOnce,
    /** 立即扫描一次到期 Cron 自动化任务。 */
    pollRoutinesOnce,
    /** 等待当前活跃运行收口并关闭数据库连接。 */
    async close() {
      closing ??= (async () => {
        shutdown.abort()
        if (timer) clearInterval(timer)
        if (catalogTimer) clearInterval(catalogTimer)
        if (routineTimer) clearInterval(routineTimer)
        await polling
        await Promise.all([...active, loginJob, catalogHeartbeat, routineJob])
        await services.close()
      })()
      await closing
    },
  }
}
