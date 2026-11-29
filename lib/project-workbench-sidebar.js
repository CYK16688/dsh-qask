import {
  bindWorkbenchSidebarNavigation
} from "./shared/chunk-YAEQBZLV.js";
import {
  translateMessage
} from "./shared/chunk-2BPMDCQO.js";

// src/project-workbench-sidebar.ts
var waitingLabels = { "plan-review": "\u8BA1\u5212\u5F85\u5BA1", question: "\u5F85\u56DE\u7B54", approval: "\u5F85\u5BA1\u6279" };
var timeUnits = [
  ["years", 365 * 864e5],
  ["months", 30 * 864e5],
  ["days", 864e5],
  ["hours", 36e5],
  ["minutes", 6e4]
];
var timeUnitLabels = {
  years: "\u5E74",
  months: "\u4E2A\u6708",
  days: "\u5929",
  hours: "\u5C0F\u65F6",
  minutes: "\u5206\u949F"
};
var G = globalThis;
var containerClass = "dsh-project-workbenches";
var workspaceRow = '[role="treeitem"][data-row-key^="workspace:"]';
var sessionRow = '[role="treeitem"][data-row-key^="session:"]';
var groupedSession = "data-dsh-workbench-grouped-session";
var retryLabel = () => translateMessage("\u91CD\u8BD5\u52A0\u8F7D\u5DE5\u4F5C\u53F0");
var loadMessages = {
  failed: "\u65E0\u6CD5\u52A0\u8F7D\u5DE5\u4F5C\u53F0",
  stale: "\u5DE5\u4F5C\u53F0\u5217\u8868\u672A\u66F4\u65B0",
  retrying: "\u6B63\u5728\u91CD\u65B0\u52A0\u8F7D\u5DE5\u4F5C\u53F0\u2026"
};
var GROUP_LIST_TIMEOUT_MS = 12e3;
function timestamp(value) {
  const parsed = typeof value === "number" ? new Date(value).getTime() : Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : void 0;
}
function bindTitleReveal(row, button, title) {
  let frame = 0;
  let hovered = false;
  let focused = false;
  function place(left, range) {
    title.scrollLeft = left;
    title.toggleAttribute("data-scrolled", left > 0);
    title.toggleAttribute("data-clipped", left < range);
  }
  function reveal() {
    const range = title.scrollWidth - title.clientWidth;
    if (range <= 8 || frame || title.scrollLeft > 0) return;
    if (G.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      place(range, range);
      return;
    }
    if (typeof G.requestAnimationFrame !== "function") return;
    let startedAt;
    function advance(now) {
      frame = 0;
      if (!title.isConnected) return;
      startedAt ??= now;
      const left = Math.min((now - startedAt) * 0.03, range);
      place(left, range);
      if (left < range) frame = G.requestAnimationFrame(advance);
    }
    frame = G.requestAnimationFrame(advance);
  }
  function reset() {
    if (hovered || focused) return;
    if (frame) G.cancelAnimationFrame(frame);
    frame = 0;
    place(0, 0);
  }
  row.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    hovered = true;
    reveal();
  });
  row.addEventListener("pointerleave", () => {
    hovered = false;
    reset();
  });
  button.addEventListener("focus", () => {
    if (!button.matches(":focus-visible")) return;
    focused = true;
    reveal();
  });
  button.addEventListener("blur", () => {
    focused = false;
    reset();
  });
}
function mountProjectWorkbenchSidebar(actions) {
  const document = G.document;
  if (!document?.body || typeof G.MutationObserver !== "function") {
    return { refresh() {
    }, refreshSessionPresentation() {
    }, group() {
      return void 0;
    }, rename() {
    }, async archive() {
    }, dispose() {
    } };
  }
  const lifetime = new AbortController();
  const views = /* @__PURE__ */ new Map();
  const hiddenRows = /* @__PURE__ */ new Set();
  const expanded = /* @__PURE__ */ new Set();
  const archiving = /* @__PURE__ */ new Set();
  let groups = [];
  let tree;
  let unbindNavigation;
  let editing;
  let loadState = "initial";
  let activeRead;
  let requested = false;
  let scheduled = false;
  let timer;
  let memberMenu;
  let mutationRevision = 0;
  function button(text, label, run) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.title = label;
    element.setAttribute("aria-label", label);
    element.addEventListener("click", (event) => {
      event.stopPropagation();
      run();
    });
    return element;
  }
  function titleButton(row, title, label, run) {
    const trigger = button("", label, run);
    trigger.title = title;
    trigger.setAttribute("data-dsh-workbench-nav", "");
    const text = document.createElement("span");
    text.className = containerClass + "__title-text";
    text.textContent = title;
    const indicator = document.createElement("span");
    indicator.className = containerClass + "__status";
    indicator.setAttribute("aria-hidden", "true");
    trigger.append(text, indicator);
    bindTitleReveal(row, trigger, text);
    return trigger;
  }
  function bindMenu(trigger, open, surface = trigger) {
    const openAt = (event, point) => {
      trigger.focus({ preventScroll: true });
      if (!open(point)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    surface.addEventListener("contextmenu", (event) => {
      if (event.defaultPrevented) return;
      const rect = trigger.getBoundingClientRect();
      openAt(event, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom });
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || !(event.key === "ContextMenu" || event.key === "F10" && event.shiftKey)) return;
      const rect = trigger.getBoundingClientRect();
      openAt(event, { x: rect.left, y: rect.bottom });
    });
  }
  function openMemberMenu(anchor, sessionId, title, { x, y }) {
    if (actions.openSessionMenu?.(sessionId, title, { x, y })) return true;
    if (!actions.deleteSession || typeof anchor.showPopover !== "function") return false;
    memberMenu?.remove();
    const menu = document.createElement("div");
    menu.className = "dsh-multipane-session-menu";
    menu.setAttribute("popover", "auto");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "\u4F1A\u8BDD\u64CD\u4F5C");
    const remove = button("\u6C38\u4E45\u5220\u9664", "\u6C38\u4E45\u5220\u9664", () => {
      menu.hidePopover();
      anchor.focus();
      actions.deleteSession?.(sessionId);
    });
    remove.setAttribute("role", "menuitem");
    menu.append(remove);
    menu.addEventListener("toggle", () => {
      if (menu.matches(":popover-open")) return;
      menu.remove();
      if (memberMenu === menu) memberMenu = void 0;
    });
    document.body.append(menu);
    memberMenu = menu;
    menu.showPopover();
    menu.style.left = `${Math.max(0, Math.min(x, G.innerWidth - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, G.innerHeight - menu.offsetHeight))}px`;
    remove.focus();
    return true;
  }
  function group(runId) {
    return groups.find((entry) => entry.id === runId);
  }
  function rename(runId) {
    const item = group(runId);
    if (!item || item.archivedAt || item.deletionPending || editing?.saving || archiving.has(runId)) return;
    editing = { id: runId, value: item.title, saving: false };
    reconcile();
    for (const { element } of views.values()) {
      const input = element.querySelector("input[data-dsh-workbench-rename]");
      if (!input) continue;
      input.focus();
      input.select();
      break;
    }
  }
  async function archive(runId) {
    const item = group(runId);
    if (!item || item.archivedAt || item.deletionPending || archiving.has(runId) || !actions.archiveGroup) return;
    archiving.add(runId);
    try {
      const updated = await actions.archiveGroup(runId);
      if (lifetime.signal.aborted) return;
      mutationRevision++;
      groups = groups.map((entry) => entry.id === runId ? { ...entry, archivedAt: updated.archivedAt } : entry);
      if (editing?.id === runId) editing = void 0;
      refresh();
    } finally {
      archiving.delete(runId);
      reconcile();
    }
  }
  function timeLabel(updatedAt, now) {
    const elapsed = Math.max(0, now - updatedAt);
    const tier = actions.relativeTime ? void 0 : timeUnits.find(([, duration]) => elapsed >= duration);
    const { unit, n } = actions.relativeTime?.(updatedAt, now) ?? (tier ? { unit: tier[0], n: Math.floor(elapsed / tier[1]) } : { unit: "now", n: 0 });
    const key = `time.${unit}`;
    const nativeLabel = actions.translateTime?.(key, { n });
    if (nativeLabel && nativeLabel !== key && nativeLabel !== `workspace.${key}`) return nativeLabel;
    return unit === "now" ? "\u521A\u521A" : `${n}${timeUnitLabels[unit] ?? ""}`;
  }
  function updateTimeLabel(time, now, button2 = time.parentElement) {
    const updatedAt = timestamp(time.getAttribute("datetime") ?? void 0);
    if (updatedAt === void 0) return;
    const label = timeLabel(updatedAt, now);
    if (time.textContent === label) return;
    time.textContent = label;
    const activity = time.dataset.activityDescription;
    button2?.setAttribute("aria-description", `${activity ? `${activity}\uFF0C` : ""}\u6700\u8FD1\u66F4\u65B0 ${label}`);
  }
  function showUpdatedAt(button2, updatedAt) {
    const time = document.createElement("time");
    time.className = `${containerClass}__status-label ${containerClass}__time`;
    time.setAttribute("datetime", new Date(updatedAt).toISOString());
    time.setAttribute("aria-hidden", "true");
    time.dataset.activityDescription = button2.getAttribute("aria-description") ?? "";
    button2.append(time);
    updateTimeLabel(time, Date.now(), button2);
  }
  function showActivity(button2, members, updatedAt, combined = false) {
    const pending = Object.entries(waitingLabels).map(([kind, label]) => ({
      label,
      count: members.filter((member) => member.pendingInteraction === kind).length
    })).filter((entry) => entry.count > 0);
    const running = members.some((member) => member.running);
    const completionUnread = members.some((member) => member.completionUnread);
    const memberIds = new Set(members.map((member) => member.sessionId));
    const childIds = new Set(members.flatMap((member) => member.runningSubagentIds ?? []));
    if (combined) for (const id of memberIds) childIds.delete(id);
    const status = pending.length ? "warning" : running || childIds.size ? "ongoing" : completionUnread ? "done" : void 0;
    if (status) {
      const details = pending.map(({ label, count }) => count === 1 ? label : `${label}\uFF08${count}\uFF09`);
      if (running) details.push("\u8FDB\u884C\u4E2D");
      if (childIds.size) details.push(`${childIds.size} \u4E2A\u5B50\u667A\u80FD\u4F53\u8FD0\u884C\u4E2D`);
      if (completionUnread) details.push(status === "done" ? "\u5DF2\u5B8C\u6210\uFF0C\u5F85\u67E5\u770B" : combined ? "\u6709\u6210\u5458\u5B8C\u6210\u5F85\u67E5\u770B" : "\u5DF2\u5B8C\u6210\uFF0C\u5F85\u67E5\u770B");
      const description = details.join("\uFF0C");
      button2.setAttribute("data-dsh-workbench-status", status);
      button2.setAttribute("aria-description", description);
      button2.title += ` \xB7 ${description}`;
    }
    if (pending.length) {
      const label = document.createElement("span");
      label.className = containerClass + "__status-label";
      label.setAttribute("aria-hidden", "true");
      const count = pending.reduce((total, entry) => total + entry.count, 0);
      label.textContent = count === 1 ? pending[0].label : `${count} \u9879\u5F85\u5904\u7406`;
      button2.append(label);
    } else if (updatedAt !== void 0) {
      showUpdatedAt(button2, updatedAt);
    }
  }
  function draw(element, projectGroups, activeRunId, activeMemberId, loadFeedback) {
    const focus = element.contains(document.activeElement) ? document.activeElement?.getAttribute("aria-label") : void 0;
    const canUseSessionMenu = actions.canOpenSessionMenu?.() ?? Boolean(actions.openSessionMenu);
    const fragment = document.createDocumentFragment();
    if (loadFeedback) {
      const feedback = document.createElement("div");
      feedback.className = containerClass + "__load-feedback";
      const message = document.createElement("span");
      message.setAttribute("role", "status");
      message.textContent = translateMessage(loadMessages[loadFeedback]);
      const retry = button(translateMessage("\u91CD\u8BD5"), retryLabel(), () => {
        if (!activeRead && !timer) refresh();
      });
      retry.className = containerClass + "__retry";
      retry.setAttribute("data-dsh-workbench-nav", "");
      if (loadFeedback === "retrying") retry.setAttribute("aria-disabled", "true");
      feedback.append(message, retry);
      fragment.append(feedback);
    }
    for (const group2 of projectGroups) {
      let updateExpansion2 = function() {
        const open = expanded.has(group2.id);
        const label = (open ? "\u6536\u8D77 " : "\u5C55\u5F00 ") + group2.title;
        expand.setAttribute("aria-label", label);
        expand.title = label;
        expand.setAttribute("aria-expanded", String(open));
        members.hidden = !open;
      };
      var updateExpansion = updateExpansion2;
      const item = document.createElement("div");
      item.className = containerClass + "__group";
      item.dataset.dshWorkbenchId = group2.id;
      const line = document.createElement("div");
      line.className = containerClass + "__line";
      const members = document.createElement("div");
      members.className = containerClass + "__members";
      members.id = "dsh-project-workbench-members-" + group2.id;
      members.setAttribute("role", "group");
      const expand = button("", "", () => {
        if (!expanded.delete(group2.id)) expanded.add(group2.id);
        updateExpansion2();
      });
      expand.className = containerClass + "__expand";
      expand.setAttribute("aria-controls", members.id);
      updateExpansion2();
      line.append(expand);
      const currentEdit = !group2.deletionPending && editing?.id === group2.id ? editing : void 0;
      if (currentEdit) {
        let cancel2 = function() {
          if (!currentEdit.saving) {
            editing = void 0;
            reconcile();
          }
        };
        var cancel = cancel2;
        const form = document.createElement("form");
        form.className = containerClass + "__rename";
        const input = document.createElement("input");
        input.value = currentEdit.value;
        input.maxLength = 80;
        input.setAttribute("aria-label", "\u5DE5\u4F5C\u53F0\u540D\u79F0");
        input.setAttribute("data-dsh-workbench-rename", "");
        input.disabled = currentEdit.saving;
        const save = button("\u4FDD\u5B58", "\u4FDD\u5B58\u5DE5\u4F5C\u53F0\u540D\u79F0", () => {
        });
        save.type = "submit";
        save.disabled = currentEdit.saving || !currentEdit.value.trim();
        input.addEventListener("input", () => {
          currentEdit.value = input.value;
          save.disabled = !currentEdit.value.trim();
        });
        form.addEventListener("keydown", (event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          cancel2();
        });
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const title = currentEdit.value.trim();
          if (!title || currentEdit.saving) return;
          currentEdit.saving = true;
          reconcile();
          void actions.renameGroup(group2.id, title).then((updated) => {
            if (lifetime.signal.aborted) return;
            groups = groups.map((entry) => entry.id === updated.id ? updated : entry);
            editing = void 0;
          }).catch((failure) => {
            if (lifetime.signal.aborted) return;
            currentEdit.error = failure instanceof Error ? failure.message : "\u65E0\u6CD5\u4FDD\u5B58\u5DE5\u4F5C\u53F0\u540D\u79F0\u3002";
            currentEdit.saving = false;
          }).finally(reconcile);
        });
        form.append(input, save, button("\u53D6\u6D88", "\u53D6\u6D88\u6539\u540D", cancel2));
        line.append(form);
        if (currentEdit.error) {
          const error = document.createElement("span");
          error.setAttribute("role", "alert");
          error.className = containerClass + "__error";
          error.textContent = currentEdit.error;
          item.append(error);
        }
      } else {
        const name = titleButton(line, group2.title, "\u6253\u5F00\u5DE5\u4F5C\u53F0 " + group2.title, () => actions.openGroup(group2));
        name.className = containerClass + "__title";
        name.disabled = Boolean(group2.deletionPending);
        if (!group2.deletionPending) {
          if (group2.id === activeRunId) name.setAttribute("aria-current", "true");
          showActivity(name, group2.members, group2.activityAt, true);
        }
        line.append(name);
        if (actions.canOpenGroupMenu?.() && actions.openGroupMenu) {
          const more = button("\u22EF", "\u7EC4\u5408\u4F1A\u8BDD\u64CD\u4F5C " + group2.title, () => {
            const { left, bottom } = more.getBoundingClientRect();
            actions.openGroupMenu?.(group2, { x: left, y: bottom });
          });
          more.className = containerClass + "__icon " + containerClass + "__quick-action";
          more.setAttribute("aria-haspopup", "menu");
          bindMenu(name.disabled ? more : name, (point) => actions.openGroupMenu?.(group2, point) === true, line);
          bindMenu(more, (point) => actions.openGroupMenu?.(group2, point) === true);
          line.append(more);
        } else {
          const edit = button("\u270E", "\u91CD\u547D\u540D " + group2.title, () => rename(group2.id));
          edit.className = containerClass + "__icon " + containerClass + "__edit";
          edit.disabled = Boolean(group2.deletionPending);
          line.append(edit);
          if (actions.dissolveGroup && !group2.deletionPending) {
            const dissolve = button("\u89E3\u6563", "\u89E3\u6563\u7EC4\u5408\uFF0C\u4FDD\u7559\u4F1A\u8BDD " + group2.title, () => actions.dissolveGroup?.(group2));
            dissolve.className = containerClass + "__quick-action";
            line.append(dissolve);
          }
          if (actions.deleteGroup) {
            const remove = button("\xD7", "\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD\u300C" + group2.title + "\u300D", () => actions.deleteGroup?.(group2.id));
            remove.className = containerClass + "__icon";
            line.append(remove);
          }
        }
        if (actions.archiveGroup && !group2.deletionPending) {
          const archiveButton = button("", "\u5F52\u6863\u7EC4\u5408\u4F1A\u8BDD " + group2.title, () => {
            archiveButton.setAttribute("aria-busy", "true");
            void archive(group2.id).catch((failure) => {
              actions.reportArchiveFailure?.(failure instanceof Error ? failure.message : "\u65E0\u6CD5\u5F52\u6863\u7EC4\u5408\u4F1A\u8BDD\u3002");
            }).finally(() => archiveButton.removeAttribute("aria-busy"));
          });
          archiveButton.className = containerClass + "__icon " + containerClass + "__quick-action " + containerClass + "__archive";
          line.append(archiveButton);
        }
      }
      if (group2.deletionPending) {
        const pending = document.createElement("span");
        pending.textContent = "\u5F85\u5220\u9664";
        line.append(pending);
      }
      for (const member of group2.members) {
        const row = document.createElement("div");
        row.className = containerClass + "__member-row";
        const canRestore = member.archived && canUseSessionMenu && actions.openSessionMenu;
        const title = member.archived ? member.title + " \xB7 \u5DF2\u5F52\u6863" : member.title;
        const child = titleButton(row, title, (canRestore ? "\u4F1A\u8BDD\u64CD\u4F5C " : "\u6253\u5F00\u4F1A\u8BDD ") + title, () => {
          if (canRestore) {
            const { left, bottom } = child.getBoundingClientRect();
            actions.openSessionMenu?.(member.sessionId, member.title, { x: left, y: bottom });
          } else if (!member.archived) actions.openSession(member.sessionId);
        });
        child.disabled = Boolean(group2.deletionPending || member.unavailable || member.archived && !canRestore);
        if (canRestore) child.setAttribute("aria-haspopup", "menu");
        child.className = containerClass + "__member";
        if (!child.disabled && member.sessionId === activeMemberId) child.setAttribute("aria-current", "true");
        if (!group2.deletionPending) showActivity(child, [member], member.activityAt);
        row.append(child);
        if (!child.disabled && (canUseSessionMenu || actions.deleteSession)) {
          const openMenu = (anchor, point) => member.archived ? actions.openSessionMenu?.(member.sessionId, member.title, point) === true : openMemberMenu(anchor, member.sessionId, member.title, point);
          const more = button("\u22EF", "\u66F4\u591A\u64CD\u4F5C " + member.title, () => {
            const { left, bottom } = more.getBoundingClientRect();
            openMenu(more, { x: left, y: bottom });
          });
          more.className = containerClass + "__icon " + containerClass + "__quick-action";
          more.setAttribute("aria-haspopup", "menu");
          bindMenu(child, (point) => openMenu(child, point));
          bindMenu(more, (point) => openMenu(more, point));
          row.append(more);
        }
        members.append(row);
      }
      item.prepend(line);
      item.append(members);
      fragment.append(item);
    }
    element.replaceChildren(fragment);
    if (focus) {
      const target = Array.from(element.querySelectorAll("[aria-label]")).find(
        (target2) => target2.getAttribute("aria-label") === focus
      );
      const focusTarget = target ?? (focus === retryLabel() ? element.querySelector("[data-dsh-workbench-nav]") : void 0) ?? element.parentElement?.querySelector(workspaceRow);
      focusTarget?.focus({ preventScroll: true });
    }
  }
  function reconcileSessionRows(grouped) {
    const pinned = new Set(actions.pinnedSessionIds?.() ?? []);
    const next = /* @__PURE__ */ new Set();
    for (const row of tree?.querySelectorAll(sessionRow) ?? []) {
      const id = row.getAttribute("data-row-key").slice("session:".length);
      const project = grouped.get(id);
      if (!project || pinned.has(id)) continue;
      if (row.contains(document.activeElement)) project.focus({ preventScroll: true });
      row.setAttribute(groupedSession, "");
      next.add(row);
    }
    for (const row of hiddenRows) if (!next.has(row)) row.removeAttribute(groupedSession);
    hiddenRows.clear();
    for (const row of next) hiddenRows.add(row);
  }
  function reconcile() {
    if (!tree?.isConnected || lifetime.signal.aborted) return;
    const seen = /* @__PURE__ */ new Set();
    const grouped = /* @__PURE__ */ new Map();
    const canOpen = actions.canOpenSession?.() ?? true;
    const canOpenGroupMenu = actions.canOpenGroupMenu?.() ?? false;
    const activeRunId = actions.activeRunId?.();
    const activeSessionId = actions.activeSessionId?.();
    const loadFeedback = loadState === "failed" || loadState === "stale" ? activeRead ? "retrying" : loadState : void 0;
    const sourceSessions = new Set(groups.map((group2) => group2.sourceSessionId));
    const memberCounts = /* @__PURE__ */ new Map();
    for (const group2 of groups) {
      for (const member of group2.members) {
        memberCounts.set(member.sessionId, (memberCounts.get(member.sessionId) ?? 0) + 1);
      }
    }
    for (const row of tree.querySelectorAll(workspaceRow)) {
      const anchor = row.parentElement;
      const section = anchor?.parentElement;
      if (!section || section.parentElement !== tree || row.getAttribute("aria-expanded") !== "true") continue;
      const id = row.getAttribute("data-row-key").slice("workspace:".length);
      const feedback = seen.size === 0 ? loadFeedback : void 0;
      const projectGroups = groups.filter((group2) => group2.workspaceId === id || !group2.workspaceId && group2.sourceCwd === actions.workspacePath?.(id));
      if (!projectGroups.length && !feedback) continue;
      const activeGroups = projectGroups.filter((group2) => !group2.archivedAt || group2.deletionPending);
      if (canOpen) {
        for (const group2 of activeGroups) {
          if (group2.deletionPending) continue;
          for (const member of group2.members) {
            if (member.createdByWorkbench === true && !member.archived && !member.unavailable && !member.showSeparately && !sourceSessions.has(member.sessionId) && memberCounts.get(member.sessionId) === 1) {
              grouped.set(member.sessionId, row);
            }
          }
        }
      }
      const visibleGroups = activeGroups.map((group2) => {
        let activityAt = timestamp(group2.updatedAt) ?? timestamp(group2.createdAt);
        const members = group2.members.map((member) => {
          const state = actions.sessionPresentation?.(member.sessionId);
          const available = !member.archived && !member.unavailable;
          const memberActivityAt = timestamp(state?.updatedAt);
          if (available && memberActivityAt !== void 0 && (activityAt === void 0 || memberActivityAt > activityAt)) {
            activityAt = memberActivityAt;
          }
          return {
            ...member,
            title: member.createdByWorkbench && state?.title ? state.title : member.title,
            activityAt: memberActivityAt,
            running: available && state?.running === true,
            completionUnread: available && state?.completionUnread === true,
            pendingInteraction: available ? state?.pendingInteraction : void 0,
            runningSubagentIds: available ? state?.runningSubagentIds : void 0
          };
        });
        return { ...group2, members, activityAt };
      });
      const activeMemberId = activeSessionId && grouped.get(activeSessionId) === row && !actions.pinnedSessionIds?.()?.includes(activeSessionId) ? activeSessionId : void 0;
      if (!visibleGroups.length && !feedback) continue;
      seen.add(id);
      let view = views.get(id);
      if (!view || view.element.parentElement !== section) {
        view?.element.remove();
        const element = document.createElement("div");
        element.className = containerClass;
        element.dataset.dshProjectWorkbenches = id;
        element.setAttribute("role", "group");
        section.insertBefore(element, anchor.nextSibling);
        view = { element, signature: "" };
        views.set(id, view);
      }
      const signature = JSON.stringify([
        visibleGroups.map((group2) => [group2.id, group2.title, group2.deletionPending, group2.members, group2.activityAt]),
        activeRunId,
        activeMemberId,
        canOpenGroupMenu,
        actions.canOpenSessionMenu?.(),
        editing?.id,
        editing?.saving,
        editing?.error,
        feedback,
        actions.language?.()
      ]);
      if (view.signature !== signature) {
        view.signature = signature;
        draw(view.element, visibleGroups, activeRunId, activeMemberId, feedback);
      }
    }
    for (const [id, view] of views) {
      if (seen.has(id)) continue;
      if (view.element.contains(document.activeElement)) {
        view.element.parentElement?.querySelector(workspaceRow)?.focus({ preventScroll: true });
      }
      view.element.remove();
      views.delete(id);
    }
    reconcileSessionRows(grouped);
  }
  function scheduleDraw() {
    if (scheduled || lifetime.signal.aborted) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      reconcile();
    });
  }
  const treeObserver = new G.MutationObserver((records) => {
    if (records.some((record) => !record.target.closest?.("." + containerClass))) scheduleDraw();
  });
  function bindTree() {
    if (lifetime.signal.aborted || tree?.isConnected && tree.querySelector(workspaceRow)) return;
    treeObserver.disconnect();
    unbindNavigation?.();
    for (const row of hiddenRows) row.removeAttribute(groupedSession);
    hiddenRows.clear();
    tree = document.querySelector(workspaceRow)?.closest('[role="tree"]');
    if (!tree) return;
    unbindNavigation = bindWorkbenchSidebarNavigation(tree);
    treeObserver.observe(tree, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-expanded", "data-row-key"] });
    scheduleDraw();
  }
  const bodyObserver = new G.MutationObserver(bindTree);
  bodyObserver.observe(document.body, { subtree: true, childList: true });
  bindTree();
  async function readGroups() {
    const controller = new AbortController();
    activeRead = controller;
    const revision = mutationRevision;
    const timeout = setTimeout(() => controller.abort(), GROUP_LIST_TIMEOUT_MS);
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    let redraw = loadState === "failed" || loadState === "stale";
    if (redraw) scheduleDraw();
    try {
      const value = await Promise.race([actions.loadGroups(controller.signal), cancelled]);
      if (lifetime.signal.aborted || controller.signal.aborted || revision !== mutationRevision) return;
      groups = value.slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      loadState = "ready";
      redraw = true;
    } catch {
      if (lifetime.signal.aborted || revision !== mutationRevision) return;
      loadState = loadState === "ready" || loadState === "stale" ? "stale" : "failed";
      redraw = true;
    } finally {
      clearTimeout(timeout);
      activeRead = void 0;
      if (redraw) scheduleDraw();
      if (requested) refresh();
    }
  }
  function refresh() {
    if (lifetime.signal.aborted) return;
    requested = true;
    if (activeRead || timer) return;
    timer = setTimeout(() => {
      timer = void 0;
      requested = false;
      void readGroups();
    }, 120);
  }
  refresh();
  const timeRefresh = G.setInterval?.(() => {
    if (document.hidden) return;
    const now = Date.now();
    for (const { element } of views.values()) {
      for (const label of element.querySelectorAll(`.${containerClass}__time`)) updateTimeLabel(label, now);
    }
  }, 3e4);
  return { refresh, refreshSessionPresentation: scheduleDraw, group, rename, archive, dispose() {
    lifetime.abort();
    activeRead?.abort();
    clearTimeout(timer);
    G.clearInterval?.(timeRefresh);
    memberMenu?.remove();
    treeObserver.disconnect();
    unbindNavigation?.();
    bodyObserver.disconnect();
    for (const row of hiddenRows) row.removeAttribute(groupedSession);
    hiddenRows.clear();
    for (const view of views.values()) view.element.remove();
    views.clear();
  } };
}
export {
  mountProjectWorkbenchSidebar
};
