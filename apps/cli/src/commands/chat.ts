import type { Command } from 'commander'
import { apiAction, checkedQuery, jsonAction, queryAction, writeOptions } from '../lib/api-command.ts'
import type { CliContext } from '../lib/context.ts'
import { CliError } from '../lib/errors.ts'
import { pollInterval, withPolling, withWaitTimeout } from '../lib/follow.ts'

function registerChatRows(group: Command, context: CliContext) {
  const rows = withWaitTimeout(
    group
      .command('rows')
      .description('查询或持续跟踪会话记录行')
      .argument('<chatId>', '会话 ID')
      .option('--before-seq <seq>', '向前翻页的最小记录序号')
      .option('--after-updated-seq <seq>', '读取此更新序号之后的增量记录行')
      .option('--limit <n>', '单次最多返回的记录行数')
      .option('--follow', '按 updatedSeq 持续轮询并输出最新记录行'),
  )
  apiAction(
    rows,
    context,
    async ({ business, arg }) => {
      const opts = rows.opts<{
        beforeSeq?: string
        afterUpdatedSeq?: string
        limit?: string
        follow?: boolean
      }>()
      const query = checkedQuery('/api/v1/bot-chats/{chatId}/rows', {
        ...(opts.beforeSeq === undefined ? {} : { beforeSeq: Number(opts.beforeSeq) }),
        ...(opts.afterUpdatedSeq === undefined ? {} : { afterUpdatedSeq: Number(opts.afterUpdatedSeq) }),
        ...(opts.limit === undefined ? {} : { limit: Number(opts.limit) }),
      })
      if (!opts.follow) return business.client.listBotChatRows(arg(), query)
      if (business.globals.json) throw new CliError('--follow 持续输出记录行，请省略 --json 或使用增量游标查询', 2)
      return withPolling(rows, async (signal) => {
        const chatId = arg()
        let afterUpdatedSeq = query?.afterUpdatedSeq ?? 0
        for (;;) {
          const result = await business.client.listBotChatRows(chatId, { afterUpdatedSeq, limit: 100 }, { signal })
          for (const row of result.data.items) context.stdout(`${JSON.stringify(row)}\n`)
          afterUpdatedSeq = Math.max(afterUpdatedSeq, result.data.latestUpdatedSeq)
          await pollInterval(signal)
        }
      })
    },
    { silentWhenFollowing: true },
  )
}

function registerApprovals(group: Command, context: CliContext) {
  const approval = group.command('approval').description('查看和处理 Bot 写操作审批')
  queryAction(
    approval.command('list').description('列出当前成员可见的审批记录'),
    context,
    '/api/v1/teams/{teamId}/bot-approvals',
    async ({ business, team }, query) => business.client.listBotApprovals(await team(), query),
  )
  jsonAction(
    approval.command('decide').description('审批或拒绝 Bot 写操作').argument('<approvalId>', '审批 ID'),
    context,
    '/api/v1/bot-approvals/{approvalId}/decide',
    ({ business, arg }, body, write) => business.client.decideBotApproval(arg(), body, write),
  )
}

function registerRoutines(group: Command, context: CliContext) {
  const routine = group.command('routine').description('管理 Bot Cron 定时与平台事件自动化任务')
  queryAction(
    routine.command('list').description('列出可见会话中的自动化任务'),
    context,
    '/api/v1/teams/{teamId}/bot-routines',
    async ({ business, team }, query) => business.client.listBotRoutines(await team(), query),
  )
  jsonAction(
    routine.command('create').description('创建 Cron 定时或事件触发自动化任务'),
    context,
    '/api/v1/teams/{teamId}/bot-routines',
    async ({ business, team }, body, write) => business.client.createBotRoutine(await team(), body, write),
  )
  jsonAction(
    routine.command('update').description('更新自动化任务配置').argument('<routineId>', '自动化任务 ID'),
    context,
    '/api/v1/bot-routines/{routineId}/update',
    ({ business, arg }, body, write) => business.client.updateBotRoutine(arg(), body, write),
  )
  jsonAction(
    routine.command('toggle').description('启用或暂停自动化任务').argument('<routineId>', '自动化任务 ID'),
    context,
    '/api/v1/bot-routines/{routineId}/toggle',
    ({ business, arg }, body, write) => business.client.toggleBotRoutine(arg(), body, write),
  )
  apiAction(
    routine.command('run-now').description('立即执行一次自动化任务').argument('<routineId>', '自动化任务 ID'),
    context,
    ({ business, arg }) => business.client.runBotRoutineNow(arg(), writeOptions(business)),
  )
  apiAction(
    routine.command('remove').description('删除自动化任务').argument('<routineId>', '自动化任务 ID'),
    context,
    ({ business, arg }) => business.client.removeBotRoutine(arg(), writeOptions(business)),
    { confirm: '确定删除该自动化任务？' },
  )
}

/**
 * 注册云端 GrokBot 会话（DM/群聊）、记录行、新上下文、非阻塞审批与自动化任务命令。
 * @param program CLI 根命令。
 * @param context CLI 执行上下文。
 * @returns 无返回值；命令只操作调用人有权访问的会话。
 */
export function registerChatCommands(program: Command, context: CliContext): void {
  const group = program.command('chat').description('管理云端智能体私聊、群聊、审批与自动化任务')
  queryAction(
    group.command('list').description('列出当前团队可见的智能体私聊与群聊'),
    context,
    '/api/v1/teams/{teamId}/bot-chats',
    async ({ business, team }, query) => business.client.listBotChats(await team(), query),
  )
  jsonAction(
    group.command('dm').description('打开或创建与指定智能体的唯一私聊'),
    context,
    '/api/v1/teams/{teamId}/bot-chats/dm',
    async ({ business, team }, body, write) => business.client.openBotDm(await team(), body, write),
  )
  jsonAction(
    group.command('create-group').description('创建多成员多智能体群聊'),
    context,
    '/api/v1/teams/{teamId}/bot-chats/group',
    async ({ business, team }, body, write) => business.client.createBotGroup(await team(), body, write),
  )
  apiAction(
    group.command('get').description('读取会话详情、成员与活跃运行').argument('<chatId>', '会话 ID'),
    context,
    ({ business, arg }) => business.client.getBotChat(arg()),
  )
  jsonAction(
    group.command('update').description('更新群聊名称、说明或默认负责人 Bot').argument('<chatId>', '会话 ID'),
    context,
    '/api/v1/bot-chats/{chatId}/update',
    ({ business, arg }, body, write) => business.client.updateBotGroup(arg(), body, write),
  )
  const members = group.command('member').description('添加或移出群聊成员或智能体')
  for (const action of ['add', 'remove'] as const) {
    jsonAction(
      members
        .command(action)
        .description(action === 'add' ? '添加群聊成员或智能体' : '移出群聊成员或智能体')
        .argument('<chatId>', '会话 ID'),
      context,
      '/api/v1/bot-chats/{chatId}/members/add',
      ({ business, arg }, body, write) => business.client.updateBotChatMember(arg(), action, body, write),
    )
  }
  apiAction(
    group.command('new-context').description('在当前会话开启新上下文并插入分割线').argument('<chatId>', '会话 ID'),
    context,
    ({ business, arg }) => business.client.startNewBotContext(arg(), writeOptions(business)),
  )
  for (const [action, archived, label] of [
    ['archive', true, '归档群聊'],
    ['unarchive', false, '恢复已归档群聊'],
  ] as const) {
    apiAction(group.command(action).description(label).argument('<chatId>', '会话 ID'), context, ({ business, arg }) =>
      business.client.setBotChatArchived(arg(), archived, writeOptions(business)),
    )
  }
  apiAction(
    group.command('remove').description('软删除群聊').argument('<chatId>', '会话 ID'),
    context,
    ({ business, arg }) => business.client.removeBotGroup(arg(), writeOptions(business)),
    { confirm: '确定软删除该群聊？正在执行的运行和定时任务将被停止。' },
  )
  jsonAction(
    group.command('send').description('向会话发送消息并触发 Bot 运行').argument('<chatId>', '会话 ID'),
    context,
    '/api/v1/bot-chats/{chatId}/messages',
    ({ business, arg }, body, write) => business.client.sendBotChatMessage(arg(), body, write),
  )
  apiAction(
    group.command('stop').description('停止智能体运行（含后台子代理）').argument('<runId>', '运行 ID'),
    context,
    ({ business, arg }) => business.client.stopBotRun(arg(), writeOptions(business)),
  )
  registerChatRows(group, context)
  registerApprovals(group, context)
  registerRoutines(group, context)
}
