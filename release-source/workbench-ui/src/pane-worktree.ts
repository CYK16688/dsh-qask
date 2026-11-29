export interface WorktreeChoice { path: string; branch?: string; /** A window of this workbench already works there. */ inUse?: string }

export function worktreeLabel(tree: WorktreeChoice): string {
  const generated = /^multipane\/([\da-f]{8})-[\da-f-]+$/i.exec(tree.branch ?? '')
  if (generated) return `multipane/${generated[1]}`
  return tree.branch || tree.path.split(/[\\/]/).filter(Boolean).at(-1) || tree.path
}
