import type { AuthEvent, AuthInteraction, AuthPrompt, CredentialStore, MutableModels } from '@earendil-works/pi-ai'
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import type { BotModelCatalogEntry } from '../bots.catalog.ts'

export type LoginEvent =
  | { kind: 'device_code'; url: string; userCode: string }
  | { kind: 'auth_url'; url: string; message?: string }
  | { kind: 'info'; message: string }

export interface LoginPrompt {
  kind: 'text' | 'secret' | 'select' | 'manual_code'
  message: string
  placeholder?: string
  options?: readonly { id: string; label: string; description?: string }[]
}

export interface BotLoginInteraction {
  signal: AbortSignal
  notify(event: LoginEvent): void
  answer(prompt: LoginPrompt, signal: AbortSignal): Promise<string>
}

export type BotProviderLogin = (
  providerId: string,
  interaction: BotLoginInteraction,
  credentials: CredentialStore,
) => Promise<void>

/**
 * 枚举 `@earendil-works/pi-ai` 内置全部对话模型及其支持的认证方式，供执行服务上报模型目录。
 * @returns 全局模型目录条目列表。
 */
export function listModelCatalog(): BotModelCatalogEntry[] {
  const models = builtinModels()
  const entries: BotModelCatalogEntry[] = []
  for (const provider of models.getProviders()) {
    const authTypes: ('api_key' | 'oauth')[] = []
    if (provider.auth.apiKey) authTypes.push('api_key')
    if (provider.auth.oauth) authTypes.push('oauth')
    if (authTypes.length === 0) continue

    for (const model of provider.getModels()) {
      entries.push({
        providerId: provider.id,
        modelId: model.id,
        displayName: model.name || model.id,
        authTypes,
        contextWindow: Math.max(1_024, Math.floor(model.contextWindow || 128_000)),
      })
    }
  }
  return entries
}

/**
 * 创建带凭据存储的 pi-ai 模型集合实例。
 * @param credentials 当前模型连接的 PG 凭据存储。
 * @returns 可直接调用 `streamSimple` 的模型集合。
 */
export function createRuntimeModels(credentials: CredentialStore): MutableModels {
  return builtinModels({ credentials })
}

function mapAuthEvent(event: AuthEvent): LoginEvent {
  if (event.type === 'device_code') {
    return { kind: 'device_code', url: event.verificationUri, userCode: event.userCode }
  }
  if (event.type === 'auth_url') {
    return { kind: 'auth_url', url: event.url, ...(event.instructions ? { message: event.instructions } : {}) }
  }
  return { kind: 'info', message: event.message }
}

function mapAuthPrompt(prompt: AuthPrompt): LoginPrompt {
  if (prompt.type === 'select') {
    return {
      kind: 'select',
      message: prompt.message,
      options: prompt.options,
    }
  }
  return {
    kind: prompt.type,
    message: prompt.message,
    ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
  }
}

/**
 * 通过 `@earendil-works/pi-ai` 完成指定提供方的 OAuth 订阅授权并写回凭据存储。
 * @param providerId 模型提供方标识。
 * @param interaction 平台异步交互适配（设备码、授权链接与回调输入）。
 * @param credentials 目标凭据存储。
 * @returns 授权完成并写入凭据后返回。
 */
export async function loginProvider(
  providerId: string,
  interaction: BotLoginInteraction,
  credentials: CredentialStore,
): Promise<void> {
  const models = builtinModels({ credentials })
  const authInteraction: AuthInteraction = {
    signal: interaction.signal,
    notify(event) {
      interaction.notify(mapAuthEvent(event))
    },
    prompt(prompt) {
      const promptSignal = prompt.signal ? AbortSignal.any([interaction.signal, prompt.signal]) : interaction.signal
      return interaction.answer(mapAuthPrompt(prompt), promptSignal)
    },
  }
  await models.login(providerId, 'oauth', authInteraction, { agentName: 'devops-grokbot' })
}
