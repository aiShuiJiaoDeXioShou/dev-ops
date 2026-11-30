import { password as promptPassword } from '@inquirer/prompts'
import type { Command } from 'commander'
import { checkedBody } from '../lib/api-command.ts'
import { businessContext, globalsOf, printBusinessResult } from '../lib/command.ts'
import { confirmDangerous } from '../lib/confirm.ts'
import type { CliContext } from '../lib/context.ts'
import { CliError } from '../lib/errors.ts'

const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 128

interface ResetPasswordOptions {
  email?: string
  passwordStdin?: boolean
}

function requireEmail(value: string | undefined): string {
  const email = value?.trim()
  if (!email) throw new CliError('user reset-password 需要 --email', 2, { code: 'MISSING_OPTION' })
  return email
}

async function readNewPassword(options: ResetPasswordOptions, context: CliContext): Promise<string> {
  if (options.passwordStdin === true) {
    const raw = await (context.readStdin ?? (async () => ''))()
    const value = raw.replace(/\r?\n$/, '')
    if (value.length === 0) throw new CliError('标准输入未提供新密码', 2, { code: 'MISSING_PASSWORD' })
    return value
  }
  const fromEnv = context.env.DEV_OPS_RESET_PASSWORD
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  if (process.stdin.isTTY === true && process.stdout.isTTY === true) {
    const first = await promptPassword({ message: '请输入新密码（8–128 个字符，输入不回显）' })
    const second = await promptPassword({ message: '请再次输入新密码确认' })
    if (first !== second) throw new CliError('两次输入的新密码不一致', 2, { code: 'PASSWORD_MISMATCH' })
    return first
  }
  throw new CliError('非交互环境请通过 --password-stdin 或 DEV_OPS_RESET_PASSWORD 提供新密码', 2, {
    code: 'MISSING_PASSWORD',
  })
}

/**
 * 注册 `devops user` 命令组：当前提供平台管理员重置指定用户密码入口。
 * @param program CLI 根命令。
 * @param context CLI 执行与输入输出上下文。
 * @returns 无返回值；密码禁止通过命令行参数传入，仅接受标准输入、环境变量或隐藏交互输入。
 */
export function registerUserCommands(program: Command, context: CliContext): void {
  const user = program.command('user').description('平台级用户运维管理')

  user
    .command('reset-password')
    .description('由平台管理员重置指定用户密码并撤销其已有登录会话（危险操作，非交互需 --yes）')
    .option('--email <email>', '目标用户邮箱，必填')
    .option('--password-stdin', '从标准输入读取新密码（不能与 --token-stdin 同时使用）')
    .action(async (_options: unknown, command: Command) => {
      const globals = globalsOf(command)
      const options = command.opts<ResetPasswordOptions>()
      const email = requireEmail(options.email)
      if (options.passwordStdin === true && globals.tokenStdin === true) {
        throw new CliError('标准输入只能用于 Token 或新密码其中之一', 2, { code: 'STDIN_CONFLICT' })
      }
      await confirmDangerous({
        yes: globals.yes === true,
        json: globals.json === true,
        message: `确认重置用户 ${email} 的密码？此操作会立即撤销该用户的全部登录会话。`,
      })
      const newPassword = await readNewPassword(options, context)
      if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
        throw new CliError('新密码长度必须在 8-128 个字符之间', 2, { code: 'INVALID_PASSWORD' })
      }
      const body = checkedBody('/api/v1/platform/users/reset-password', { email, newPassword })
      const business = await businessContext(command, context)
      const result = await business.client.resetPlatformUserPassword(body)
      printBusinessResult(context, globals, result)
    })
}
