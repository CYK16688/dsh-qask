import { ComparisonStore as SharedComparisonStore } from '../../workbench-core/src/comparison-store.js'
import { activeDshWorkbenchData } from './workbench-data.js'

export * from '../../workbench-core/src/comparison-store.js'

export function comparisonDataRoot(): string {
  return activeDshWorkbenchData().paths.stateDirectory
}

export class ComparisonStore extends SharedComparisonStore {
  constructor(directory?: string, { coordinateProcesses = false } = {}) {
    super(activeDshWorkbenchData(), { directory, coordinateProcesses })
  }
}
