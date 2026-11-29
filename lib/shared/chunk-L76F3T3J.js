import {
  platformName
} from "./chunk-VUQK5XXH.js";
import {
  browserStorage
} from "./chunk-EYO7ZU5X.js";

// ../workbench-ui/src/workbench-groups.ts
var WORKBENCHES_CHANGED_EVENT = "qask-workbenches-changed";
var archiveFilters = {
  active: { label: "\u672A\u5F52\u6863", empty: "\u6682\u65E0\u672A\u5F52\u6863\u7684\u5DE5\u4F5C\u53F0" },
  archived: { label: "\u5DF2\u5F52\u6863", empty: "\u6682\u65E0\u5DF2\u5F52\u6863\u7684\u5DE5\u4F5C\u53F0" },
  all: { label: "\u5168\u90E8", empty: "\u8FD8\u6CA1\u6709\u4FDD\u5B58\u7684\u5DE5\u4F5C\u53F0" }
};
var keyFor = (cwd) => "dsh-multipane:last-workbench:" + cwd;
function canForgetWorkbench(entry) {
  return entry.canForget !== false && !entry.selectedRouteId && (Boolean(entry.dismissedAt) || entry.phase === "ready" || entry.phase === "cancelled");
}
function lastViewedWorkbench(cwd) {
  try {
    return browserStorage()?.getItem(keyFor(cwd)) || void 0;
  } catch {
    return void 0;
  }
}
function rememberWorkbench(cwd, runId) {
  if (!cwd || !runId) return;
  try {
    browserStorage()?.setItem(keyFor(cwd), runId);
  } catch {
  }
}
function createWorkbenchGroupList(React) {
  const h = React.createElement;
  const cls = (part) => "dsh-workbench-groups__" + part;
  const button = (content, props) => h("button", { type: "button", className: "dsh-multipane__button", ...props }, content);
  const icon = (path) => h("svg", {
    viewBox: "0 0 16 16",
    width: 14,
    height: 14,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true
  }, h("path", { d: path }));
  return function WorkbenchGroupList({
    groups,
    currentId,
    loading,
    disabled,
    error,
    onOpenGroup,
    onOpenSession,
    onOpenSessionMenu,
    onRename,
    onNew,
    onForget,
    onOpenGroupMenu,
    onDissolve,
    archiveFilter = "active",
    onArchiveFilter,
    onSetArchived
  }) {
    const [expansion, setExpansion] = React.useState({});
    const [edit, setEdit] = React.useState(null);
    const [saving, setSaving] = React.useState(false);
    const [feedback, setFeedback] = React.useState("");
    const [archiveStatus, setArchiveStatus] = React.useState("");
    async function save(group, value) {
      const title = value.trim();
      if (!title || saving || disabled) return;
      setFeedback("");
      if (title === group.title) {
        setEdit(null);
        return;
      }
      setSaving(true);
      try {
        await onRename(group.id, title);
        setEdit(null);
      } catch (failure) {
        setFeedback(failure instanceof Error ? failure.message : "\u65E0\u6CD5\u4FDD\u5B58\u5DE5\u4F5C\u53F0\u540D\u79F0\u3002");
      } finally {
        setSaving(false);
      }
    }
    async function setArchived(group, archived, trigger) {
      if (!onSetArchived || saving || disabled) return;
      setFeedback("");
      setArchiveStatus("");
      if (archiveFilter !== "all" && trigger && trigger.ownerDocument.activeElement === trigger) {
        trigger.closest(".dsh-workbench-groups")?.querySelector("select")?.focus();
      }
      setSaving(true);
      try {
        await onSetArchived(group, archived);
        setArchiveStatus(archived ? `\u5DF2\u5F52\u6863\u300C${group.title}\u300D` : `\u5DF2\u6062\u590D\u300C${group.title}\u300D\uFF0C\u53EF\u5728\u672A\u5F52\u6863\u5217\u8868\u4E2D\u627E\u5230\u3002`);
      } catch (failure) {
        setFeedback(failure instanceof Error ? failure.message : archived ? "\u65E0\u6CD5\u5F52\u6863\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u91CD\u8BD5\u3002" : "\u65E0\u6CD5\u6062\u590D\u5DE5\u4F5C\u53F0\uFF0C\u8BF7\u91CD\u8BD5\u3002");
      } finally {
        setSaving(false);
      }
    }
    return h(
      "section",
      { className: "dsh-workbench-groups", "aria-label": "\u5DE5\u4F5C\u53F0\u5217\u8868", "aria-busy": loading || void 0 },
      h(
        "div",
        { className: cls("toolbar") },
        button([icon("M8 3v10M3 8h10"), "\u65B0\u5EFA\u5DE5\u4F5C\u53F0"], { disabled: disabled || saving, onClick: onNew }),
        onArchiveFilter && h("select", {
          className: "dsh-multipane__field",
          "aria-label": "\u5DE5\u4F5C\u53F0\u5F52\u6863\u72B6\u6001",
          value: archiveFilter,
          disabled,
          onChange: (event) => {
            setEdit(null);
            setFeedback("");
            setArchiveStatus("");
            onArchiveFilter(event.currentTarget.value);
          }
        }, ...Object.entries(archiveFilters).map(([value, { label }]) => h("option", { key: value, value }, label)))
      ),
      loading && !groups.length && h("p", { role: "status" }, "\u6B63\u5728\u52A0\u8F7D\u5DE5\u4F5C\u53F0\u2026"),
      (error || feedback) && h("p", { role: "alert" }, error || feedback),
      onSetArchived && h("div", { role: "status", className: cls("status") }, archiveStatus),
      !loading && !error && !groups.length && h("p", null, archiveFilters[onArchiveFilter ? archiveFilter : "all"].empty),
      h("ul", { className: cls("list") }, ...groups.map((group) => {
        const expanded = expansion[group.id] ?? group.id === currentId;
        const childId = "dsh-workbench-members-" + group.id;
        const activeEdit = edit?.id === group.id ? edit : null;
        const groupMenu = onOpenGroupMenu;
        const archived = Boolean(group.archivedAt);
        const archiveAction = archived ? "\u6062\u590D\u5DE5\u4F5C\u53F0" : "\u5F52\u6863\u5DE5\u4F5C\u53F0";
        const created = new Date(group.createdAt);
        const date = Number.isFinite(created.getTime()) ? created.toLocaleString(void 0, {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit"
        }) : "";
        const rename = () => {
          setFeedback("");
          setEdit({ id: group.id, value: group.title });
        };
        function openGroupMenu(event) {
          if (event.defaultPrevented || disabled || saving || activeEdit) return;
          const anchor = event.currentTarget;
          const { left, bottom } = anchor.getBoundingClientRect();
          const point = "clientX" in event && (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : { x: left, y: bottom };
          if (!groupMenu || !groupMenu(group, point, {
            rename,
            setArchived: onSetArchived ? (value) => setArchived(group, value) : void 0
          })) return;
          event.preventDefault();
          event.stopPropagation();
        }
        const keyboardMenu = groupMenu ? (event) => {
          if (!event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "ContextMenu" || event.shiftKey && event.key === "F10")) openGroupMenu(event);
        } : void 0;
        return h(
          "li",
          { key: group.id },
          h(
            "div",
            { className: cls("row"), onContextMenu: groupMenu ? openGroupMenu : void 0 },
            button(icon(expanded ? "m4 6 4 4 4-4" : "m6 4 4 4-4 4"), {
              className: "dsh-multipane__button " + cls("icon"),
              "aria-label": (expanded ? "\u6536\u8D77 " : "\u5C55\u5F00 ") + group.title,
              "aria-expanded": expanded,
              "aria-controls": childId,
              disabled: disabled || !group.members.length,
              onClick: () => setExpansion((previous) => ({ ...previous, [group.id]: !expanded }))
            }),
            activeEdit ? h(
              "form",
              { className: cls("rename"), onSubmit: (event) => {
                event.preventDefault();
                void save(group, activeEdit.value);
              }, onKeyDown: (event) => {
                if (event.key === "Escape" && !saving) {
                  event.stopPropagation();
                  setEdit(null);
                  setFeedback("");
                }
              } },
              h("input", {
                className: "dsh-multipane__field",
                "aria-label": "\u5DE5\u4F5C\u53F0\u540D\u79F0",
                value: activeEdit.value,
                maxLength: 80,
                autoFocus: true,
                disabled: disabled || saving,
                onChange: (event) => {
                  setEdit({ id: group.id, value: event.currentTarget.value });
                  setFeedback("");
                }
              }),
              h("button", {
                className: "dsh-multipane__button",
                type: "submit",
                disabled: disabled || saving || !activeEdit.value.trim()
              }, "\u4FDD\u5B58"),
              button("\u53D6\u6D88", { disabled: saving, onClick: () => {
                setEdit(null);
                setFeedback("");
              } })
            ) : [
              button(h("span", null, group.title), {
                key: "title",
                className: "dsh-multipane__button " + cls("name"),
                title: group.title,
                "aria-current": group.id === currentId ? "true" : void 0,
                disabled: disabled || saving || group.deletionPending,
                onKeyDown: keyboardMenu,
                onClick: () => onOpenGroup(group)
              }),
              archiveFilter === "all" && archived && h("span", { key: "archived", className: cls("archive-status") }, "\u5DF2\u5F52\u6863"),
              date && h("time", { key: "date", className: cls("date"), dateTime: group.createdAt }, date),
              !groupMenu && button(icon("m3 11 7-7 2 2-7 7H3zM9 5l2 2"), {
                key: "rename",
                className: "dsh-multipane__button " + cls("icon"),
                title: "\u91CD\u547D\u540D",
                "aria-label": "\u91CD\u547D\u540D " + group.title,
                disabled: disabled || saving || group.deletionPending,
                onClick: rename
              }),
              onSetArchived && button(archived ? "\u6062\u590D" : icon("M3 6h10v7H3zM2 3h12v3H2zM6.5 9h3"), {
                key: "archive",
                className: archived ? "dsh-multipane__button" : "dsh-multipane__button " + cls("icon"),
                title: archiveAction,
                "aria-label": (archived ? "\u6062\u590D " : "\u5F52\u6863 ") + group.title,
                disabled: disabled || saving || group.deletionPending,
                onClick: (event) => {
                  void setArchived(group, !archived, event?.currentTarget);
                }
              }),
              groupMenu && button(icon("M3 8h.01M8 8h.01M13 8h.01"), {
                key: "menu",
                className: "dsh-multipane__button " + cls("icon"),
                title: "\u7EC4\u5408\u4F1A\u8BDD\u64CD\u4F5C",
                "aria-label": "\u7EC4\u5408\u4F1A\u8BDD\u64CD\u4F5C " + group.title,
                "aria-haspopup": "menu",
                disabled: disabled || saving,
                onClick: openGroupMenu,
                onKeyDown: keyboardMenu
              }),
              !groupMenu && onDissolve && !group.deletionPending && button("\u89E3\u6563", {
                key: "dissolve",
                "aria-label": "\u89E3\u6563\u7EC4\u5408\uFF0C\u4FDD\u7559\u4F1A\u8BDD " + group.title,
                disabled: disabled || saving,
                onClick: () => onDissolve(group)
              }),
              !onOpenGroupMenu && !onDissolve && onForget && canForgetWorkbench(group) && button(icon("M6 6l4 4M10 6l-4 4"), {
                key: "delete",
                className: "dsh-multipane__button " + cls("icon") + " " + cls("delete"),
                title: "\u5220\u9664\u8FD9\u6B21\u5BF9\u6BD4\u8BB0\u5F55",
                "aria-label": "\u5220\u9664 " + group.title,
                disabled: disabled || saving,
                onClick: () => {
                  setFeedback("");
                  onForget(group);
                }
              })
            ]
          ),
          h(
            "ul",
            { id: childId, className: cls("members"), hidden: !expanded },
            ...group.members.map((member) => {
              const restoreMenu = Boolean(member.archived && onOpenSessionMenu);
              const label = member.archived ? member.title + " \xB7 \u5DF2\u5F52\u6863" : member.title;
              function openMenu(event) {
                const { left, bottom } = event.currentTarget.getBoundingClientRect();
                const point = "clientX" in event && (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : { x: left, y: bottom };
                if (!onOpenSessionMenu?.(member.sessionId, member.title, point)) return;
                event.preventDefault();
                event.stopPropagation();
              }
              return h(
                "li",
                { key: member.sessionId },
                button(h("span", null, label), {
                  className: "dsh-multipane__button " + cls("name"),
                  title: label,
                  disabled: disabled || saving || group.deletionPending || member.unavailable || member.archived && !restoreMenu,
                  "aria-label": (restoreMenu ? "\u4F1A\u8BDD\u64CD\u4F5C " : "\u6253\u5F00\u4F1A\u8BDD ") + label,
                  "aria-haspopup": restoreMenu ? "menu" : void 0,
                  onContextMenu: onOpenSessionMenu ? openMenu : void 0,
                  onKeyDown: onOpenSessionMenu ? (event) => {
                    if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") openMenu(event);
                  } : void 0,
                  onClick: (event) => {
                    if (restoreMenu) {
                      openMenu(event);
                      return;
                    }
                    if (member.archived) return;
                    setFeedback("");
                    if (onOpenSession(member.sessionId) === false) setFeedback(platformName() + " \u6682\u65F6\u65E0\u6CD5\u6253\u5F00\u8FD9\u6761\u4F1A\u8BDD\u3002");
                  }
                })
              );
            })
          )
        );
      }))
    );
  };
}

export {
  WORKBENCHES_CHANGED_EVENT,
  canForgetWorkbench,
  lastViewedWorkbench,
  rememberWorkbench,
  createWorkbenchGroupList
};
