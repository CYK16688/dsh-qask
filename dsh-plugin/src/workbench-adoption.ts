import type { WorkbenchAdoptionCapabilities } from '../../workbench-core/src/host.js'

export const dshWorkbenchAdoption = {
  versionedResults: true,
  continueInheritedResults: true,
  continueInIntegrationTarget: true,
  isolateNextRound: true,
} satisfies WorkbenchAdoptionCapabilities
