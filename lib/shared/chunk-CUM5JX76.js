// ../workbench-ui/src/pane-worktree.ts
function worktreeLabel(tree) {
  const generated = /^multipane\/([\da-f]{8})-[\da-f-]+$/i.exec(tree.branch ?? "");
  if (generated) return `multipane/${generated[1]}`;
  return tree.branch || tree.path.split(/[\\/]/).filter(Boolean).at(-1) || tree.path;
}

export {
  worktreeLabel
};
