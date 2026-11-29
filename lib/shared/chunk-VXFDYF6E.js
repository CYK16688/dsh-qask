import {
  worktreeLabel
} from "./chunk-CUM5JX76.js";

// ../workbench-ui/src/comparison-worktree.ts
var emptyFields = { baseRef: "", branch: "", directoryName: "" };
var fieldLabels = { baseRef: "\u8D77\u59CB\u5206\u652F\u6216\u63D0\u4EA4", branch: "\u5206\u652F\u540D", directoryName: "\u76EE\u5F55\u540D" };
var fieldDefaults = { baseRef: "\u9ED8\u8BA4\u5F53\u524D\u63D0\u4EA4", branch: "\u6309\u5DE5\u4F5C\u6811\u504F\u597D\u751F\u6210", directoryName: "\u6309\u5DE5\u4F5C\u6811\u504F\u597D\u751F\u6210" };
var WORKTREE_LIST_TIMEOUT_MS = 12e3;
function normalizedPath(path) {
  return path.replace(/[\\/]+/g, "/").replace(/\/$/, "") || "/";
}
function containingWorktree(directory, worktrees) {
  if (!directory) return;
  const cwd = normalizedPath(directory);
  let match;
  for (const { path } of worktrees) {
    const root = normalizedPath(path);
    if (cwd === root) return path;
    if (cwd.startsWith(root.endsWith("/") ? root : root + "/") && (!match || root.length > match.normalized.length)) {
      match = { path, normalized: root };
    }
  }
  return match?.path;
}
function createComparisonWorktreeControl(React, { directWorktreeCleanupOnly = false, createWithDefaults = false } = {}) {
  const h = React.createElement;
  const directoryGroup = () => directWorktreeCleanupOnly ? "\u5207\u6362\u5DE5\u4F5C\u76EE\u5F55" : "\u4ED3\u5E93\u5DE5\u4F5C\u6811";
  const branchGroup = () => directWorktreeCleanupOnly ? "\u5728\u5F53\u524D\u76EE\u5F55\u5207\u6362 Git \u5206\u652F" : "\u672C\u5730\u5206\u652F";
  const createFields = createWithDefaults ? ["branch"] : ["baseRef", "branch", "directoryName"];
  const icon = (path) => h(
    "svg",
    {
      className: "dsh-multipane__icon",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.65,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true
    },
    h("path", { d: path })
  );
  const branchIcon = () => icon("M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8");
  return function ComparisonWorktreeControl({
    id,
    title,
    cwd,
    branch,
    gitStatus: status,
    kind,
    historical,
    unconfirmed,
    cleanedAt,
    purgedAt,
    released,
    pending,
    selection,
    options,
    readOptions,
    readGitStatus,
    readOptionsScope,
    projectDirectory,
    worktreeDirectory,
    currentAllowed,
    currentReadOnly = true,
    busy,
    onChoose,
    onBranch,
    retry,
    onCancelSwitch,
    observedDirectory,
    onCreate,
    onDelete,
    onWorkspace,
    onSettings,
    taskControls
  }) {
    const gitStatus = status?.unavailable ? void 0 : status;
    const gitUnavailable = status?.unavailable === true;
    const [open, setOpen] = React.useState(false);
    const [revision, setRevision] = React.useState(0);
    const [createView, setCreateView] = React.useState(void 0);
    const [fields, setFields] = React.useState(emptyFields);
    const [read, setRead] = React.useState(void 0);
    const [gitCheck, setGitCheck] = React.useState(void 0);
    const [localWorktrees, setLocalWorktrees] = React.useState(void 0);
    const [changing, setChanging] = React.useState(false);
    const [checkingDelete, setCheckingDelete] = React.useState(false);
    const [feedback, setFeedback] = React.useState(void 0);
    const changeInFlight = React.useRef(false);
    const trigger = React.useRef(null);
    const popup = React.useRef(null);
    const listBody = React.useRef(null);
    const listRestore = React.useRef(null);
    const mounted = React.useRef(false);
    const shouldLoad = Boolean(readOptions);
    const shouldReadGit = Boolean(readGitStatus);
    const scope = JSON.stringify([shouldLoad, shouldReadGit, readOptionsScope, projectDirectory]);
    const currentList = React.useRef({ scope, revision });
    if (currentList.current.scope !== scope || currentList.current.revision !== revision) currentList.current = { scope, revision };
    const key = currentList.current;
    const result = read?.key === key ? read : void 0;
    const loading = open && shouldLoad && !result;
    const checkingGit = shouldReadGit && gitCheck?.key !== key;
    const branchStatusUnavailable = shouldReadGit && gitCheck?.key === key && (!gitCheck.checked || !gitStatus);
    const loadError = result && "error" in result ? result.error : void 0;
    const view = createView === key ? "create" : "menu";
    const actionFeedback = feedback?.key === key ? feedback : void 0;
    const created = localWorktrees?.key === key ? localWorktrees.items : [];
    const popupId = "dsh-comparison-worktree-" + id.replace(/[^\w-]/g, "-");
    const anchor = "--" + popupId;
    const choices = shouldLoad ? result && "options" in result ? result.options : void 0 : options;
    const projectTree = choices?.projectWorktree ?? projectDirectory;
    const selectionPath = selection?.mode === "existing" ? selection.path : void 0;
    const selectedTree = choices?.worktrees.find((tree) => tree.path === selectionPath);
    const directory = pending && selectionPath ? selectionPath : cwd;
    const directoryParts = directory?.split(/[\\/]/).filter(Boolean) ?? [];
    const directoryLabel = directoryParts.length > 2 ? "\u2026/" + directoryParts.slice(-2).join("/") : directory;
    const current = pending ? selection?.mode === "current" || kind === "shared" && !selection : Boolean(cwd && cwd === projectDirectory);
    const byPath = new Map(created.map((tree) => [tree.path, tree]));
    for (const tree of choices?.worktrees ?? []) byPath.set(tree.path, tree);
    const worktrees = [...byPath.values()];
    const selectedDirectory = pending ? current ? projectTree : selectionPath : worktreeDirectory ?? cwd;
    const activeTree = cleanedAt || purgedAt || released ? void 0 : !pending && worktreeDirectory ? worktrees.find((tree) => normalizedPath(tree.path) === normalizedPath(worktreeDirectory))?.path : containingWorktree(selectedDirectory, worktrees);
    const createdOrder = new Map(created.map((tree, index) => [tree.path, index + 1]));
    const rank = (tree) => tree.path === activeTree ? 0 : tree.path === projectTree ? 1 : createdOrder.has(tree.path) ? 2 : 3;
    worktrees.sort((a, b) => rank(a) - rank(b) || (createdOrder.get(b.path) ?? 0) - (createdOrder.get(a.path) ?? 0) || a.path.localeCompare(b.path));
    const showActions = Boolean(onChoose || onCreate);
    const createDisabled = changing || checkingDelete || busy || loading || !choices?.git || choices.canCreate === false;
    const directorySection = onChoose ? directoryGroup() : "\u5DE5\u4F5C\u76EE\u5F55";
    const label = released ? "\u76EE\u5F55\u5DF2\u5220\u9664" : purgedAt ? "\u5DF2\u6C38\u4E45\u5220\u9664" : cleanedAt ? "\u5DF2\u56DE\u6536" : unconfirmed ? "\u4E0A\u6B21\u8BB0\u5F55\u7684\u5DE5\u4F5C\u76EE\u5F55" : kind === "mainline" ? "\u4E3B\u7EBF\u5DE5\u4F5C\u76EE\u5F55" : current ? currentReadOnly ? "\u9879\u76EE\u76EE\u5F55 \xB7 \u53EA\u8BFB" : "\u9879\u76EE\u76EE\u5F55" : pending && !directory ? "\u5F85\u9009\u62E9\u9879\u76EE\u76EE\u5F55" : pending ? selection?.mode === "existing" ? "\u5DF2\u6709\u5DE5\u4F5C\u6811" : "\u5F00\u59CB\u65F6\u65B0\u5EFA\u5DE5\u4F5C\u6811" : kind === "isolated" ? "\u72EC\u7ACB\u5DE5\u4F5C\u6811" : directory ? "\u5DE5\u4F5C\u76EE\u5F55" : "\u5C1A\u672A\u5206\u914D\u5DE5\u4F5C\u76EE\u5F55";
    const selectedBranch = pending && !current ? selection?.mode === "create" ? selection.branch : selectedTree?.branch : gitStatus ? gitStatus.branch : branch;
    const displayBranch = selectedBranch ?? (pending && !current ? void 0 : gitStatus?.commit?.slice(0, 8));
    const checkedOutBranches = new Set(worktrees.map((tree) => tree.branch));
    const freeBranches = onBranch ? (choices?.branches ?? []).filter((item) => item !== selectedBranch && !checkedOutBranches.has(item)) : [];
    const resumableBranches = new Set(choices?.resumableBranches);
    const changeLabel = gitUnavailable ? "Git \u72B6\u6001\u6682\u4E0D\u53EF\u7528" : gitStatus && (gitStatus.conflicts ? `${gitStatus.conflicts} \u4E2A\u51B2\u7A81` : gitStatus.changed ? `${gitStatus.changed} \u4E2A\u6539\u52A8` : "\u5DE5\u4F5C\u533A\u5E72\u51C0");
    const gitSummary = gitStatus?.shared ? `\u5171\u4EAB\u76EE\u5F55 \xB7 ${changeLabel}` : changeLabel;
    const name = pending && selection?.mode === "create" ? selection.branch || selection.directoryName || "\u65B0\u5EFA\u5DE5\u4F5C\u6811" : pending && !selection && kind === "isolated" ? "\u72EC\u7ACB\u5DE5\u4F5C\u6811" : directory ? worktreeLabel({ path: directory, branch: displayBranch }) : "\u5DE5\u4F5C\u6811";
    React.useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);
    React.useEffect(() => {
      const menu = popup.current;
      if (!open || !menu) return;
      const dismiss = (event) => {
        if (event.newState === "closed") setOpen(false);
      };
      menu.addEventListener("toggle", dismiss);
      menu.showPopover?.({ source: trigger.current });
      return () => {
        menu.removeEventListener("toggle", dismiss);
        if (menu.matches?.(":popover-open")) menu.hidePopover();
      };
    }, [open]);
    React.useEffect(() => {
      if (!open) return;
      const menu = popup.current;
      if (view === "menu" && (loading || listRestore.current?.scope === scope)) {
        listBody.current?.focus({ preventScroll: true });
        return;
      }
      const target = view === "create" ? menu?.querySelector("input") : menu?.querySelector('[aria-current="true"] button:not(:disabled):not(.dsh-comparison__worktree-delete)') ?? menu?.querySelector("button:not(:disabled):not(.dsh-comparison__worktree-delete)") ?? menu?.querySelector('[tabindex="0"]');
      target?.focus({ preventScroll: true });
    }, [open, view, key]);
    React.useEffect(() => {
      if (!open || !shouldLoad || !readOptions) return;
      const controller = new AbortController();
      const timeout = setTimeout(() => {
        controller.abort();
        if (currentList.current === key) setRead({ key, error: "\u8BFB\u53D6\u5DE5\u4F5C\u6811\u8D85\u65F6\u3002" });
      }, WORKTREE_LIST_TIMEOUT_MS);
      void readOptions(controller.signal).then((value) => {
        if (!controller.signal.aborted && currentList.current === key) setRead({ key, options: value });
      }).catch((failure) => {
        if (!controller.signal.aborted && currentList.current === key) {
          setRead({ key, error: failure instanceof Error ? failure.message : String(failure) });
        }
      }).finally(() => clearTimeout(timeout));
      return () => {
        clearTimeout(timeout);
        controller.abort();
      };
    }, [open, key]);
    React.useEffect(() => {
      if (!open || !readGitStatus) return;
      const controller = new AbortController();
      const finish = (checked) => {
        if (!controller.signal.aborted && currentList.current === key) setGitCheck({ key, checked });
      };
      void readGitStatus(controller.signal).then(finish, () => finish(false));
      return () => controller.abort();
    }, [open, key, shouldReadGit]);
    React.useEffect(() => {
      const restore = listRestore.current;
      if (!open || view !== "menu" || loading || !restore || !listBody.current) return;
      listRestore.current = null;
      if (restore.scope !== scope || loadError) return;
      const rows = Array.from(listBody.current.querySelectorAll("[data-worktree-path]"));
      const target = rows.find((row) => row.dataset.worktreePath === restore.path) ?? listBody.current;
      target.focus({ preventScroll: true });
      listBody.current.scrollTop = restore.scrollTop;
    }, [open, view, key, loading, loadError]);
    function close() {
      const menu = popup.current;
      const active = menu?.ownerDocument?.activeElement;
      setOpen(false);
      if (menu && (menu.contains(active) || active === menu.ownerDocument.body)) {
        trigger.current?.focus({ preventScroll: true });
      }
    }
    async function checkDelete(id2, path) {
      if (!onDelete || checkingDelete || loading || changeInFlight.current || busy) return;
      const menu = popup.current;
      let scrollTop = 0;
      setFeedback(void 0);
      setCheckingDelete(true);
      try {
        await onDelete({
          id: id2,
          path,
          pauseList() {
            if (!isCurrentList()) return false;
            if (menu && (popup.current !== menu || !menu.matches(":popover-open"))) return false;
            scrollTop = listBody.current?.scrollTop ?? 0;
            close();
            return true;
          },
          restoreList(deleted) {
            if (!isCurrentList()) return;
            const index = worktrees.findIndex((tree) => tree.path === path);
            const nearbyPath = worktrees[index + 1]?.path ?? worktrees[index - 1]?.path;
            listRestore.current = { scope, scrollTop, path: deleted ? nearbyPath ?? path : path };
            setRevision((previous) => previous + 1);
            setOpen(true);
          }
        });
      } catch (failure) {
        reportError(failure);
      } finally {
        if (mounted.current) setCheckingDelete(false);
      }
    }
    function isCurrentList() {
      return mounted.current && currentList.current === key;
    }
    function reportError(failure) {
      if (isCurrentList()) setFeedback({ key, error: failure instanceof Error ? failure.message : String(failure) });
    }
    async function changeWorkspace(change, closeOnSuccess = true) {
      if (changeInFlight.current || checkingDelete || busy) return;
      changeInFlight.current = true;
      setFeedback(void 0);
      setChanging(true);
      try {
        await change();
        if (closeOnSuccess && isCurrentList()) close();
      } catch (failure) {
        reportError(failure);
      } finally {
        changeInFlight.current = false;
        if (mounted.current) setChanging(false);
      }
    }
    async function choose(choice) {
      if (onChoose) await changeWorkspace(() => onChoose(choice));
    }
    async function copy() {
      if (!directory) return;
      try {
        await globalThis.navigator.clipboard.writeText(directory);
        if (isCurrentList()) setFeedback({ key, message: "\u5DF2\u590D\u5236\u76EE\u5F55" });
      } catch {
        if (isCurrentList()) setFeedback({ key, message: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u9009\u4E2D\u4E0A\u65B9\u8DEF\u5F84\u624B\u52A8\u590D\u5236\u3002" });
      }
    }
    function option(label2, onClick, props = {}, leading) {
      return h("button", {
        type: "button",
        className: "dsh-multipane__button dsh-pane-worktree__option",
        onClick,
        disabled: changing || busy,
        ...props
      }, ...leading ? [leading, label2] : [label2]);
    }
    function footerIcon(label2, path, action) {
      return h("button", {
        type: "button",
        className: "dsh-multipane__button dsh-multipane__button--icon",
        "aria-label": label2,
        title: label2,
        disabled: changing || busy,
        onClick: action
      }, icon(path));
    }
    function createWorktree(choice) {
      if (!onCreate) return choose(choice);
      return changeWorkspace(async () => {
        const tree = await onCreate(choice);
        if (!isCurrentList()) return;
        setLocalWorktrees((previous) => ({ key, items: [
          ...previous?.key === key ? previous.items.filter((item) => item.path !== tree.path) : [],
          tree
        ] }));
        setFeedback({ key, message: `\u5DF2\u65B0\u5EFA\u5DE5\u4F5C\u6811\u300C${worktreeLabel(tree)}\u300D\uFF0C\u5F53\u524D\u7A97\u53E3\u7EE7\u7EED\u4F7F\u7528\u539F\u5DE5\u4F5C\u6811\u3002` });
        setCreateView(void 0);
      }, false);
    }
    function submitCreate() {
      const choice = { mode: "create" };
      for (const key2 of createFields) {
        const value = fields[key2].trim();
        if (value) choice[key2] = value;
      }
      void createWorktree(choice);
    }
    function showCreateForm() {
      setFeedback(void 0);
      setFields(!createWithDefaults && pending && selection?.mode === "create" ? { baseRef: selection.baseRef ?? "", branch: selection.branch ?? "", directoryName: selection.directoryName ?? "" } : emptyFields);
      setCreateView(key);
    }
    return h(
      "div",
      { className: "dsh-pane-worktree dsh-comparison__worktree" },
      h(
        "button",
        {
          type: "button",
          ref: trigger,
          className: "dsh-multipane__button dsh-pane-worktree__trigger",
          style: { anchorName: anchor },
          title: [label, displayBranch, gitSummary, directory].filter(Boolean).join(" \xB7 "),
          "aria-label": `${title} \u7684\u5DE5\u4F5C\u6811`,
          "aria-haspopup": "dialog",
          "aria-expanded": open,
          "aria-description": [displayBranch, gitSummary].filter(Boolean).join(" \xB7 ") || void 0,
          "aria-controls": open ? popupId : void 0,
          onClick: () => {
            listRestore.current = null;
            setRevision((previous) => previous + 1);
            setOpen((previous) => !previous);
          }
        },
        branchIcon(),
        h("span", null, name),
        (gitUnavailable || Boolean(gitStatus?.changed || gitStatus?.shared)) && h(
          "span",
          {
            className: "dsh-comparison__git-count",
            "aria-hidden": true,
            "data-conflict": gitStatus?.conflicts ? "true" : void 0
          },
          h(
            "span",
            { className: "dsh-comparison__git-count-text" },
            gitStatus?.shared && "\u5171\u4EAB",
            gitStatus?.shared && gitStatus.changed > 0 && " \xB7 ",
            gitUnavailable || gitStatus?.changed ? changeLabel : void 0
          )
        ),
        h("span", { className: "dsh-comparison__worktree-chevron" }, icon("m7 10 5 5 5-5"))
      ),
      open && h(
        "div",
        {
          id: popupId,
          ref: popup,
          popover: "auto",
          role: "dialog",
          className: "dsh-pane-worktree__menu dsh-comparison__worktree-menu",
          "aria-label": `${title} \u7684\u5DE5\u4F5C\u6811\u8BE6\u60C5`,
          "data-view": view,
          style: { positionAnchor: anchor }
        },
        view === "menu" && h(
          "div",
          { className: "dsh-comparison__worktree-info" },
          h("strong", null, label, historical ? " \xB7 \u5386\u53F2\u7A97\u53E3" : ""),
          directory && h("code", {
            tabIndex: 0,
            "aria-label": "\u5DE5\u4F5C\u76EE\u5F55\u8DEF\u5F84",
            "aria-description": directory,
            title: directory
          }, directoryLabel)
        ),
        view === "menu" && h(
          "div",
          { ref: listBody, className: "dsh-comparison__worktree-body", tabIndex: 0 },
          worktrees.length > 0 && directWorktreeCleanupOnly && h("div", { className: "dsh-comparison__worktree-section-label", "aria-hidden": true }, directorySection),
          worktrees.length > 0 && h(
            "ul",
            { className: "dsh-comparison__worktree-list", "aria-label": directorySection },
            ...worktrees.map((tree) => {
              const active = tree.path === activeTree;
              const treeName = worktreeLabel(tree);
              const useProject = tree.path === projectTree;
              const owner = active ? void 0 : tree.inUse;
              const ownedByAnotherWorkbench = owner === "\u5176\u4ED6\u5DE5\u4F5C\u53F0";
              const usage = ownedByAnotherWorkbench ? "\u4ECD\u88AB\u5176\u4ED6\u5DE5\u4F5C\u53F0\u5F15\u7528" : owner ? tree.releasable ? `\u5173\u8054\u300C${owner}\u300D` : `\u6B63\u5728\u88AB\u300C${owner}\u300D\u4F7F\u7528` : void 0;
              const treeLabel = useProject && onChoose ? "\u4F7F\u7528\u9879\u76EE\u76EE\u5F55" : treeName;
              const detail = active ? pending ? "\u5DF2\u9009\u62E9" : "\u5F53\u524D\u7A97\u53E3" : ownedByAnotherWorkbench ? "\u5176\u4ED6\u5DE5\u4F5C\u53F0" : owner ?? (useProject ? onChoose ? tree.branch : "\u9879\u76EE\u76EE\u5F55" : createdOrder.has(tree.path) ? "\u521A\u521B\u5EFA" : void 0);
              const hint = [treeName, tree.path, usage ?? detail, usage && "\u5171\u7528\u65F6\uFF0C\u6587\u4EF6\u6539\u52A8\u4F1A\u4E92\u76F8\u5F71\u54CD\u3002"].filter(Boolean).join("\n");
              const cleanupId = !useProject && (tree.releasable || !active && !tree.inUse) ? tree.cleanupId : void 0;
              const deleteLabel = (directWorktreeCleanupOnly ? "\u5220\u9664\u5DE5\u4F5C\u6811\u76EE\u5F55 " : "\u5220\u9664\u5DE5\u4F5C\u6811 ") + treeName;
              const name2 = h("span", { title: hint }, treeLabel);
              const status2 = detail && h("small", { title: usage ?? detail }, detail);
              return h(
                "li",
                {
                  key: tree.path,
                  className: "dsh-comparison__worktree-row",
                  "aria-current": active ? "true" : void 0,
                  "data-worktree-path": tree.path,
                  tabIndex: -1
                },
                onChoose ? option(h("span", { className: "dsh-comparison__worktree-entry" }, name2, status2), () => {
                  if (active && (!useProject || current)) close();
                  else void choose(useProject ? { mode: "current" } : { mode: "existing", path: tree.path });
                }, {
                  disabled: changing || checkingDelete || busy || useProject && !currentAllowed,
                  "aria-label": usage && !useProject ? `${treeName} \xB7 ${usage}` : treeLabel,
                  "aria-description": usage ? "\u5171\u7528\u65F6\uFF0C\u6587\u4EF6\u6539\u52A8\u4F1A\u4E92\u76F8\u5F71\u54CD\u3002" : detail,
                  title: useProject && !currentAllowed ? "\u5E76\u884C\u4FEE\u6539\u9700\u8981\u72EC\u7ACB\u5DE5\u4F5C\u6811" : hint
                }) : h("div", { className: "dsh-comparison__worktree-entry dsh-comparison__worktree-entry--readonly" }, name2, status2),
                onDelete && cleanupId ? h("button", {
                  type: "button",
                  className: "dsh-multipane__button dsh-multipane__button--icon dsh-comparison__worktree-delete",
                  "aria-label": deleteLabel,
                  title: deleteLabel,
                  disabled: checkingDelete || loading || changing || busy,
                  onClick: () => {
                    void checkDelete(cleanupId, tree.path);
                  }
                }, icon("m7 7 10 10m0-10L7 17")) : active && h("span", { className: "dsh-comparison__worktree-current", title: "\u5F53\u524D\u5DE5\u4F5C\u6811", "aria-hidden": true }, icon("m6 12 4 4 8-8"))
              );
            })
          ),
          onBranch && freeBranches.length > 0 && h(
            "div",
            { className: "dsh-comparison__worktree-branch-section" },
            h("div", { className: "dsh-comparison__worktree-section-label", "aria-hidden": true }, branchGroup()),
            h(
              "ul",
              { className: "dsh-comparison__worktree-list", "aria-label": branchGroup() },
              ...freeBranches.map((branch2) => {
                const reserved = resumableBranches.has(branch2);
                const hint = reserved ? "\u6B64\u5206\u652F\u7528\u4E8E\u91CD\u5EFA\u539F\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u6811\u3002" : `\u5728\u5F53\u524D\u76EE\u5F55\u5207\u6362\u5230 ${branch2}`;
                return h(
                  "li",
                  { key: branch2, className: "dsh-comparison__worktree-row" },
                  option(
                    reserved ? h(
                      "span",
                      { className: "dsh-comparison__worktree-entry" },
                      h("span", { title: branch2 }, branch2),
                      h("small", null, "\u7EED\u804A\u4FDD\u7559")
                    ) : branch2,
                    () => {
                      void changeWorkspace(() => onBranch(branch2));
                    },
                    {
                      disabled: reserved || loading || changing || checkingDelete || busy || checkingGit || branchStatusUnavailable || Boolean(gitStatus?.changed),
                      title: hint,
                      "aria-label": reserved ? branch2 : void 0,
                      "aria-description": reserved ? hint : void 0
                    }
                  )
                );
              })
            ),
            checkingGit && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, "\u6B63\u5728\u68C0\u67E5 Git \u6539\u52A8\u2026"),
            branchStatusUnavailable && !gitUnavailable && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, "Git \u72B6\u6001\u6682\u4E0D\u53EF\u7528"),
            !checkingGit && !branchStatusUnavailable && Boolean(gitStatus?.changed) && h(
              "p",
              { className: "dsh-comparison__worktree-feedback" },
              "\u5F53\u524D\u5DE5\u4F5C\u6811\u6709\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u5904\u7406\u6539\u52A8\u540E\u53EF\u5207\u6362\u5206\u652F\u3002"
            )
          ),
          gitUnavailable && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, changeLabel),
          gitStatus && Boolean(gitStatus.shared || gitStatus.changed || gitStatus.conflicts || gitStatus.ahead || gitStatus.behind || gitStatus.files.length) && h(
            "div",
            { className: "dsh-comparison__git-details" },
            h(
              "div",
              null,
              gitStatus.shared && "\u5171\u4EAB\u76EE\u5F55 \xB7 ",
              changeLabel,
              Boolean(gitStatus.ahead) && ` \xB7 \u76F8\u5BF9\u4E0A\u6E38\u9886\u5148 ${gitStatus.ahead} \u4E2A\u63D0\u4EA4`,
              Boolean(gitStatus.behind) && ` \xB7 \u76F8\u5BF9\u4E0A\u6E38\u843D\u540E ${gitStatus.behind} \u4E2A\u63D0\u4EA4`
            ),
            gitStatus.files.length > 0 && h("ul", { "aria-label": "\u672A\u63D0\u4EA4\u6587\u4EF6" }, ...gitStatus.files.map((file) => h(
              "li",
              { key: file.path },
              h("code", { title: file.path }, file.path),
              h("small", null, file.conflict ? "\u51B2\u7A81" : file.untracked ? "\u672A\u8DDF\u8E2A" : file.staged && file.unstaged ? "\u90E8\u5206\u6682\u5B58" : file.staged ? "\u5DF2\u6682\u5B58" : "\u672A\u6682\u5B58")
            ))),
            gitStatus.changed > gitStatus.files.length && h("small", null, `\u53E6\u6709 ${gitStatus.changed - gitStatus.files.length} \u4E2A\u6587\u4EF6`)
          ),
          gitStatus?.shared && h(
            "p",
            { className: "dsh-comparison__worktree-feedback" },
            "\u8FD9\u4E2A\u76EE\u5F55\u6B63\u88AB\u591A\u4E2A\u7A97\u53E3\u5171\u7528\uFF0C\u4E00\u4E2A\u7A97\u53E3\u7684\u6587\u4EF6\u6539\u52A8\u4F1A\u5F71\u54CD\u5176\u4ED6\u7A97\u53E3\u3002"
          ),
          taskControls,
          observedDirectory && h(
            "p",
            { className: "dsh-comparison__worktree-feedback", role: "status" },
            "\u539F\u751F\u4F1A\u8BDD\u5DF2\u79FB\u5230 ",
            h("code", null, observedDirectory),
            "\u3002\u8BF7\u9009\u62E9\u5DE5\u4F5C\u6811\uFF0C\u91CD\u65B0\u7ED1\u5B9A\u4F1A\u8BDD\u6743\u9650\u3002"
          ),
          retry && onChoose && onCancelSwitch && h(
            "div",
            { className: "dsh-multipane__actions" },
            option("\u91CD\u8BD5\u5207\u6362", () => {
              void choose(retry);
            }),
            option("\u653E\u5F03\u5207\u6362", () => {
              void changeWorkspace(onCancelSwitch);
            })
          ),
          loading && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, "\u8BFB\u53D6\u5DE5\u4F5C\u6811\u2026"),
          loadError && h(
            "div",
            { className: "dsh-comparison__worktree-feedback" },
            h("p", { role: "alert" }, loadError),
            option("\u91CD\u65B0\u8BFB\u53D6\u5DE5\u4F5C\u6811", () => setRevision((previous) => previous + 1))
          ),
          !loading && choices && (!choices.git || choices.canCreate === false || !worktrees.length) && h(
            "p",
            { className: "dsh-comparison__worktree-feedback" },
            !choices.git ? "\u6B64\u9879\u76EE\u5C1A\u672A\u4F7F\u7528 Git\uFF0C\u5404\u7A97\u53E3\u5171\u4EAB\u9879\u76EE\u76EE\u5F55\u3002" : choices.canCreate === false ? "\u9879\u76EE\u5C1A\u65E0\u63D0\u4EA4\uFF0C\u5B8C\u6210\u9996\u6B21\u63D0\u4EA4\u540E\u53EF\u65B0\u5EFA\u5DE5\u4F5C\u6811\u3002" : "\u6B64\u9879\u76EE\u6CA1\u6709\u53EF\u5217\u51FA\u7684\u5DE5\u4F5C\u6811\u3002"
          )
        ),
        checkingDelete && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, "\u6B63\u5728\u68C0\u67E5\u5DE5\u4F5C\u6811\u2026"),
        view === "menu" && h(
          "div",
          { className: "dsh-comparison__worktree-footer" },
          h(
            "div",
            { className: "dsh-comparison__worktree-actions" },
            onChoose && !byPath.has(projectTree ?? "") && option(
              "\u4F7F\u7528\u9879\u76EE\u76EE\u5F55",
              () => {
                if (current) close();
                else void choose({ mode: "current" });
              },
              {
                "aria-current": current ? "true" : void 0,
                disabled: changing || busy || !projectDirectory || !currentAllowed,
                title: currentAllowed ? projectDirectory : "\u5E76\u884C\u4FEE\u6539\u9700\u8981\u72EC\u7ACB\u5DE5\u4F5C\u6811"
              }
            ),
            showActions && option("\u65B0\u5EFA\u5DE5\u4F5C\u6811", () => {
              if (createWithDefaults) void createWorktree({ mode: "create" });
              else showCreateForm();
            }, {
              className: "dsh-multipane__button dsh-comparison__worktree-create-action",
              disabled: createDisabled
            }, icon("M12 5v14M5 12h14")),
            showActions && createWithDefaults && option("\u6307\u5B9A\u5206\u652F\u540D\u2026", showCreateForm, { disabled: createDisabled }),
            onWorkspace && option("\u9009\u62E9\u9879\u76EE\u76EE\u5F55", () => {
              close();
              onWorkspace();
            }),
            h(
              "div",
              { className: "dsh-comparison__worktree-utilities" },
              directory && footerIcon("\u590D\u5236\u76EE\u5F55", "M9 9h11v11H9zM15 5H5v10", () => {
                void copy();
              }),
              footerIcon("\u5DE5\u4F5C\u6811\u8BBE\u7F6E", "M4 7h16M4 17h16M8 4v6m8 4v6", () => {
                close();
                onSettings();
              })
            )
          )
        ),
        view === "create" && h(
          "div",
          {
            className: "dsh-comparison__worktree-create",
            role: "group",
            "aria-label": "\u65B0\u5EFA\u5DE5\u4F5C\u6811",
            onKeyDown: (event) => {
              if (event.key !== "Enter" || event.target?.tagName !== "INPUT" || event.nativeEvent?.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              submitCreate();
            }
          },
          ...createFields.map((key2) => h(
            "label",
            { key: key2 },
            createWithDefaults ? "Git \u5206\u652F\u540D" : fieldLabels[key2],
            h("input", {
              className: "dsh-multipane__field",
              value: fields[key2],
              placeholder: createWithDefaults ? "\u7559\u7A7A\u81EA\u52A8\u751F\u6210" : onCreate && key2 === "baseRef" ? "\u9ED8\u8BA4\u9879\u76EE\u76EE\u5F55\u7684\u5F53\u524D\u63D0\u4EA4" : fieldDefaults[key2],
              disabled: changing || busy,
              autoComplete: "off",
              spellCheck: false,
              maxLength: 240,
              onChange: (event) => {
                const value = event.currentTarget.value;
                setFields((previous) => ({ ...previous, [key2]: value }));
              }
            })
          )),
          h(
            "div",
            { className: "dsh-multipane__actions" },
            h("button", {
              type: "button",
              className: "dsh-multipane__button",
              disabled: changing || busy,
              onClick: () => setCreateView(void 0)
            }, "\u8FD4\u56DE"),
            h("button", {
              type: "button",
              className: "dsh-multipane__button dsh-multipane__button--primary",
              disabled: changing || busy,
              onClick: submitCreate
            }, onCreate ? "\u65B0\u5EFA" : pending ? "\u786E\u8BA4" : "\u65B0\u5EFA\u5E76\u4F7F\u7528")
          )
        ),
        actionFeedback?.error && h("p", { className: "dsh-comparison__worktree-feedback", role: "alert" }, actionFeedback.error),
        actionFeedback?.message && h("p", { className: "dsh-comparison__worktree-feedback", role: "status" }, actionFeedback.message)
      )
    );
  };
}

export {
  createComparisonWorktreeControl
};
