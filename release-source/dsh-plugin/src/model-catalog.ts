import { ComparisonError } from './comparison.js'
import type { ComparisonModel } from './comparison-types.js'
import type { MultipaneHostContext } from './host-context.js'

export function sessionControllerOf(ctx: MultipaneHostContext) {
  const service = ctx.sessionController ?? ctx.get?.('sessionController')
  if (service?.resolveAgent === undefined) {
    throw new ComparisonError('unavailable', 'the sessionController service is unavailable', 503)
  }
  return service as NonNullable<MultipaneHostContext['sessionController']>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const timedOut = Symbol('timed out')

async function waitFor<T>(promise: Promise<T>, ms: number): Promise<T | typeof timedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

function modelValidationTimeoutMs(): number {
  const value = Number(process.env.MULTIPANE_TIMEOUT_MS)
  return Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff ? value : 15000
}

interface ModelRegistry {
  listModels?(provider: string): Promise<readonly { id: string }[]>
  resolveCallConfig?(selection: ComparisonModel): Promise<unknown>
  resolveModelInfo?(provider: string, model: string): Promise<unknown>
}

export async function validateComparisonModel(ctx: MultipaneHostContext, selection: ComparisonModel): Promise<void> {
  const registry = ctx.get?.('llm') as ModelRegistry | undefined
  if (typeof registry?.listModels !== 'function' && typeof registry?.resolveCallConfig !== 'function' &&
      typeof registry?.resolveModelInfo !== 'function') {
    throw new ComparisonError('unavailable', '当前 DSH 无法校验指定模型。请将供应商和模型留空，使用默认模型。', 503)
  }

  const { provider, model } = selection
  async function check() {
    if (typeof registry?.listModels === 'function') {
      const models = await registry.listModels(provider)
      if (!models.some((entry) => entry.id === model)) throw new Error('该模型不在供应商的 DSH 模型列表中。')
    }
    if (typeof registry?.resolveCallConfig === 'function') await registry.resolveCallConfig({ provider, model })
    else if (typeof registry?.resolveModelInfo === 'function') await registry.resolveModelInfo(provider, model)
  }

  let result
  try {
    result = await waitFor(check(), modelValidationTimeoutMs())
  } catch (error) {
    throw new ComparisonError('bad-request', `模型「${provider}/${model}」不可用。${errorMessage(error)}`)
  }
  if (result === timedOut) throw new ComparisonError('unavailable', '校验模型超时，请重试。', 503)
}
