import type { IntegrationPreview, IntegrationStep } from '../../workbench-core/src/comparison-git-merge.js'

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

/** A restricted window can edit conflict files. The user runs Git in its worktree. */
export function nativeConflictResolution(preview: IntegrationPreview, step: IntegrationStep, cwd?: string) {
  const position = preview.steps.indexOf(step)
  if (!cwd || position < 0 || step.status !== 'conflict' ||
      !objectId.test(step.commit) || !objectId.test(preview.target.head)) return
  if (preview.steps.slice(0, position).some(source => source.status === 'clean')) {
    return {waiting: '请先单独合入预览中排在此窗口之前的可合入窗口，再重新预检。'}
  }
  const command = 'git merge --no-commit --no-ff ' + preview.target.head
  const instructions = [
    '请在此窗口的工作树操作 Git：' + cwd,
    '用 git status 确认工作树干净，用 git rev-parse HEAD 核对当前提交为 ' + step.commit + '。',
    '执行 ' + command + '，在此窗口准备冲突文件。',
    '模型完成文件修改后，核对 git diff，再用 git add 逐项暂存已处理的文件。用 git commit 完成合并后，回工作台重新预检。',
  ]
  const files: string[] = []
  let size = 0
  for (const path of step.files) {
    const quoted = JSON.stringify(path)
    if ((size += quoted.length + 1) > 12_000) break
    files.push(quoted)
  }
  const prompt = [
    '我在你的工作树准备了 Git 合并，请协助解决文件冲突。',
    '工作树 ' + JSON.stringify(cwd) + '，窗口提交 ' + step.commit + '，目标提交 ' + preview.target.head + '。',
    '先确认这些文件是否存在需要解决的冲突。若没有冲突、文件不符合预检，或无法确认准备状态，请停下并说明。',
    ...files,
    ...(step.truncated || files.length < step.files.length ? ['以上是部分文件，按工作树中实际冲突处理。'] : []),
    '只处理冲突文件并报告验证结果。由我核对、暂存和提交修改。',
  ].join('\n')
  return {instructions, prompt}
}
