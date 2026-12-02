export interface TestCheckoutVersion {
  root: string
  repositoryIdentity: string
  branch: string
  head: string
  contentFingerprint: string
}

export const TEST_CHECKOUT_RECORD = 'plugin:dsh-multipane/test-checkout'

export interface TestEvidence {
  command: string
  output: string
  status: 'passed' | 'failed' | 'running' | 'reported'
  provenance?: {
    sessionId?: string
    cwd?: string
    turn: number
    callSeq?: number
    resultSeq?: number
    exitCode?: number
    checkout?: TestCheckoutVersion
    standalone: boolean
  }
  note?: string
}

/** Saved records from older versions can contain a status inferred from the tool alone. */
export function verifiedTestStatus(test: TestEvidence): TestEvidence['status'] {
  if (test.status !== 'passed' && test.status !== 'failed') return test.status
  const code = test.provenance?.exitCode
  return test.provenance?.standalone && typeof code === 'number' && Number.isSafeInteger(code) &&
    (test.status === 'passed' ? code === 0 : code > 0 && code <= 255)
    ? test.status : 'reported'
}
