import {realpath} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import type {ToolCallEvent, ToolResultEvent} from '@earendil-works/pi-coding-agent'
import {inspectTestCheckout, pendingCheckoutTest} from '../../workbench-core/src/merge-test-checkout.js'
import {testCommand} from '../../workbench-core/src/broadcast-results.js'
import type {TestCheckoutVersion} from '../../workbench-core/src/test-evidence.js'

export interface PiTestHooks {
  start(event: ToolCallEvent, cwd: string): Promise<void>
  finish(event: ToolResultEvent, cwd: string): Promise<void>
}
export type MergeTestTargets = () => Promise<ReadonlyMap<string, ReadonlySet<string>>>
export type PiCheckoutRecord = {callId: string; command: string; cwd: string; exitCode: number; checkout: TestCheckoutVersion}

/** Pi awaits these native extension hooks before dispatch and before delivering the result. */
export function createPiTestHooks(targets: MergeTestTargets, record: (data: PiCheckoutRecord) => void): PiTestHooks {
  const calls = new Map<string, {cwd: string; command: string; before: NonNullable<Awaited<ReturnType<typeof inspectTestCheckout>>>}>()
  return {
    async start(event, directory) {
      if (event.parentToolCallId || !['bash', 'powershell'].includes(event.toolName)) return
      calls.delete(event.toolCallId)
      const input = event.input
      if (!('command' in input) || typeof input.command !== 'string') return
      const command = input.command.trim()
      if (!testCommand({name: 'bash', arguments: input}, command)?.standalone) return
      try {
        const cwd = await realpath(directory)
        if (!pendingCheckoutTest(await targets(), cwd, command)) return
        const before = await inspectTestCheckout(cwd)
        if (before) calls.set(event.toolCallId, {cwd, command, before})
      } catch { /* An unreadable checkout supplies no verification evidence. */ }
    },
    async finish(event, directory) {
      const pending = calls.get(event.toolCallId)
      calls.delete(event.toolCallId)
      if (!pending || event.parentToolCallId || !['bash', 'powershell'].includes(event.toolName) ||
          typeof event.input.command !== 'string' || event.input.command.trim() !== pending.command) return
      const structured = event.structuredContent
      if (!structured || typeof structured !== 'object' || !('exit_code' in structured)) return
      const exit = structured.exit_code
      if (typeof exit !== 'number' || !Number.isInteger(exit) || exit < 0 || exit > 255 || event.isError !== (exit !== 0)) return
      try {
        if (await realpath(directory) === pending.cwd && isDeepStrictEqual(pending.before, await inspectTestCheckout(pending.cwd))) {
          record({callId: event.toolCallId, command: pending.command, cwd: pending.cwd, exitCode: exit, checkout: pending.before.checkout})
        }
      } catch { /* Keep the normal shell result when its version cannot be verified. */ }
    },
  }
}
