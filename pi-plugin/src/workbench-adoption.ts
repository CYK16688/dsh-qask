import type { WorkbenchAdoptionCapabilities } from '../../workbench-core/src/host.js'

export const piWorkbenchAdoption = {
  versionedResults: true,
  continueInheritedResults: true,
  continueInIntegrationTarget: true,
  isolateNextRound: true,
} satisfies WorkbenchAdoptionCapabilities
