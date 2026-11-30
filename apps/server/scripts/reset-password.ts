import { loadConfig } from '../src/platform/config/env.ts'
import { createDatabase } from '../src/platform/database/client.ts'
import { createIdentityAuth } from '../src/modules/identity/identity.auth.ts'
import { resetUserPasswordByEmail } from '../src/modules/identity/identity.password.ts'

const USAGE = [
  '用法：',
  '  RESET_EMAIL=<邮箱> RESET_NEW_PASSWORD=<新密码> pnpm --dir apps/server reset:password',
  "  printf '%s' '<新密码>' | RESET_EMAIL=<邮箱> pnpm --dir apps/server reset:password",
  '',
  '安全约束：禁止通过命令行参数传递密码；新密码仅支持环境变量 RESET_NEW_PASSWORD 或标准输入管道。',
].join('\n')

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '')
}

function readEmail(): string {
  const email = process.env.RESET_EMAIL?.trim()
  if (!email) throw new Error('RESET_EMAIL 未配置，无法重置用户密码')
  return email
}

async function readNewPassword(): Promise<string> {
  const fromEnv = process.env.RESET_NEW_PASSWORD
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  if (process.stdin.isTTY !== true) {
    const fromStdin = await readStdinText()
    if (fromStdin.length > 0) return fromStdin
  }
  throw new Error('RESET_NEW_PASSWORD 未配置（也可通过标准输入管道提供新密码）')
}

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`${USAGE}\n`)
  process.exit(0)
}
if (args.length > 0) {
  throw new Error(`不允许通过命令行参数传递凭据。\n${USAGE}`)
}

const email = readEmail()
const newPassword = await readNewPassword()
const config = loadConfig(process.env)
const database = createDatabase(config, () => {})
const auth = createIdentityAuth(database.db, config, null)

try {
  const result = await resetUserPasswordByEmail(database.db, auth, email, newPassword)
  process.stdout.write(
    `已重置用户密码：${result.email}（用户 ID：${result.userId}，已撤销会话数：${result.revokedSessionCount}）\n`,
  )
} finally {
  await database.close()
}
