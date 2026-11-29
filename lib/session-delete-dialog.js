import {
  platformName
} from "./shared/chunk-VUQK5XXH.js";

// ../workbench-ui/src/session-delete-dialog.ts
var cls = (name) => "dsh-comparison__" + name;
function createSessionDeleteDialog(document, actions, {
  hostName = platformName(),
  worktreeCleanupLocation = "\u5DE5\u4F5C\u53F0"
} = {}) {
  let dismissActive;
  function element(tag, text = "", className = "") {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function open(id, kind = "session", label) {
    const dissolving = kind === "dissolve";
    if (dismissActive || dissolving && !actions.dissolve) return;
    const group = kind === "group";
    const target = dissolving ? void 0 : actions[kind];
    const previous = document.activeElement;
    const dialog = element("dialog", "", cls("selection-dialog"));
    const frame = element("div", "", cls("dialog-frame"));
    const header = element("header", "", cls("dialog-header"));
    const title = element("h2", dissolving ? `\u89E3\u6563\u300C${label || "\u6B64\u7EC4\u5408"}\u300D\uFF1F` : group ? "\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD" : "\u6C38\u4E45\u5220\u9664\u4F1A\u8BDD");
    title.id = "multipane-delete-title";
    const body = element("div", "", cls("dialog-body"));
    const checking = group ? "\u6B63\u5728\u6838\u5BF9\u7EC4\u5408\u4F1A\u8BDD\u53CA\u4FDD\u7559\u8303\u56F4\u2026" : "\u6B63\u5728\u6838\u5BF9\u4F1A\u8BDD\u548C\u6210\u679C\u4F4D\u7F6E\u2026";
    const description = element("p", dissolving ? `\u5C06\u79FB\u9664\u7EC4\u5408\u548C\u5BF9\u6BD4\u8BB0\u5F55\uFF0C\u4FDD\u7559\u5404\u4E2A\u4F1A\u8BDD\u3001\u5F52\u6863\u72B6\u6001\u548C\u5DE5\u4F5C\u6811\u3002\u5DE5\u4F5C\u6811\u4ECD\u53EF\u5728${worktreeCleanupLocation}\u4E2D\u6E05\u7406\u3002` : checking);
    description.id = "multipane-delete-description";
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.setAttribute("aria-describedby", description.id);
    const details = element("div", "", cls("session-delete-details"));
    const status = element("p", "", cls("muted"));
    status.setAttribute("role", "status");
    status.hidden = true;
    const error = element("p", "", "dsh-multipane__alert");
    error.setAttribute("role", "alert");
    error.hidden = true;
    const footer = element("footer", "", cls("dialog-footer"));
    const buttonClass = "dsh-multipane__button " + cls("dialog-button");
    const cancel = element("button", "\u53D6\u6D88", buttonClass);
    cancel.type = "button";
    cancel.autofocus = true;
    const retry = element("button", "\u91CD\u65B0\u6838\u5BF9", buttonClass);
    retry.type = "button";
    const confirm = element(
      "button",
      dissolving ? "\u89E3\u6563\u7EC4\u5408" : group ? "\u6C38\u4E45\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD" : "\u6C38\u4E45\u5220\u9664",
      buttonClass + (dissolving ? " dsh-multipane__button--primary" : " " + cls("button-danger"))
    );
    confirm.type = "button";
    confirm.disabled = !dissolving;
    header.append(title);
    body.append(description, status, error);
    footer.append(cancel, confirm);
    frame.append(header, body, footer);
    dialog.append(frame);
    let working = false;
    let needsPreview = false;
    let impact;
    function cleanup() {
      if (dismissActive !== close) return;
      dismissActive = void 0;
      dialog.remove();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    }
    function close() {
      if (dialog.open) dialog.close();
      cleanup();
    }
    function showError(failure, fallback) {
      error.textContent = failure instanceof Error ? failure.message : fallback;
      error.hidden = false;
    }
    function offerPreviewRetry(failure, fallback) {
      impact = void 0;
      confirm.disabled = true;
      details.remove();
      details.replaceChildren();
      description.textContent = "\u91CD\u65B0\u6838\u5BF9\u540E\u518D\u786E\u8BA4\u5220\u9664\u3002";
      showError(failure, fallback);
      if (!needsPreview) body.append(retry);
      needsPreview = true;
    }
    dialog.addEventListener("close", cleanup, { once: true });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!working) close();
    });
    cancel.addEventListener("click", () => {
      if (!working) close();
    });
    retry.addEventListener("click", () => {
      void loadPreview();
    });
    confirm.addEventListener("click", async () => {
      if (working || !impact && !dissolving) return;
      working = true;
      confirm.disabled = cancel.disabled = true;
      error.hidden = true;
      status.textContent = dissolving ? "\u6B63\u5728\u89E3\u6563\u7EC4\u5408\u2026" : "\u6B63\u5728\u6C38\u4E45\u5220\u9664\u2026";
      status.hidden = false;
      try {
        if (dissolving) {
          await actions.dissolve?.(id);
          close();
          return;
        }
        if (!target || !impact) return;
        const result = await target.remove(id, impact.token);
        if (!dialog.open) return;
        if (result.status === "pending") {
          status.hidden = true;
          offerPreviewRetry(new Error("\u5220\u9664\u5C1A\u672A\u5B8C\u6210\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u540E\u518D\u8BD5\u3002"), "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002");
          retry.focus();
        } else if (result.status === "removed") close();
        else throw new Error(`${hostName} \u672A\u786E\u8BA4\u5220\u9664\u7ED3\u679C\uFF0C\u8BF7\u6838\u5BF9\u540E\u91CD\u8BD5\u3002`);
      } catch (failure) {
        if (!dialog.open) return;
        status.hidden = true;
        if (target && failure instanceof Error && "code" in failure && failure.code === "stale") {
          offerPreviewRetry(failure, "\u5220\u9664\u786E\u8BA4\u5DF2\u8FC7\u671F\u3002");
          retry.focus();
        } else {
          showError(failure, dissolving ? "\u65E0\u6CD5\u89E3\u6563\u7EC4\u5408\uFF0C\u8BF7\u91CD\u8BD5\u3002" : "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002");
          confirm.disabled = false;
        }
      } finally {
        working = false;
        cancel.disabled = false;
      }
    });
    dismissActive = close;
    document.body.append(dialog);
    try {
      dialog.showModal();
    } catch (failure) {
      cleanup();
      throw failure;
    }
    void loadPreview();
    async function loadPreview() {
      if (!target || retry.disabled || !dialog.open) return;
      retry.disabled = true;
      description.textContent = checking;
      error.hidden = true;
      try {
        const value = await target.preview(id);
        if (!dialog.open) return;
        if (value.requiresRestart) {
          offerPreviewRetry(new Error("\u6B64\u4F1A\u8BDD\u4ECD\u5728\u4F7F\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002"), "\u65E0\u6CD5\u5220\u9664\u4F1A\u8BDD\u3002");
          return;
        }
        const groupImpact = group && "sessionCount" in value ? value : void 0;
        impact = value;
        title.textContent = group ? `\u6C38\u4E45\u5220\u9664\u7EC4\u5408\u4F1A\u8BDD\u300C${value.title}\u300D\uFF1F` : `\u6C38\u4E45\u5220\u9664\u300C${value.title}\u300D\uFF1F`;
        if (groupImpact) {
          const count = groupImpact.sessionCount > 0 ? `\uFF0C\u4EE5\u53CA\u5176\u4E2D ${groupImpact.sessionCount} \u4E2A\u4F1A\u8BDD\u7684\u804A\u5929\u6D88\u606F\u3001\u56DE\u590D\u3001\u5DE5\u5177\u8BB0\u5F55\u548C\u9644\u4EF6\u94FE\u63A5` : "";
          description.textContent = `\u5C06\u6C38\u4E45\u5220\u9664\u8FD9\u6761\u7EC4\u5408\u8BB0\u5F55${count}\u3002\u6B64\u64CD\u4F5C\u65E0\u6CD5\u64A4\u9500\u3002`;
          const preserved = groupImpact.preservedSessionCount > 0 ? `\uFF08\u5171 ${groupImpact.preservedSessionCount} \u4E2A\uFF09` : "";
          details.append(element("p", `\u5171\u4EAB\u4F1A\u8BDD\u548C\u72EC\u7ACB\u7684\u6765\u6E90\u4F1A\u8BDD${preserved}\u4F1A\u4FDD\u7559\uFF0C\u53EF\u7EE7\u7EED\u5355\u72EC\u6253\u5F00\u3002`));
        } else {
          description.textContent = "\u5C06\u6C38\u4E45\u5220\u9664\u8FD9\u6761\u4F1A\u8BDD\u7684\u6D88\u606F\u3001\u56DE\u590D\u3001\u5DE5\u5177\u8BB0\u5F55\u3001\u9644\u4EF6\u94FE\u63A5\u53CA\u5173\u8054\u7684\u5DE5\u4F5C\u53F0\u8BB0\u5F55\u3002\u6B64\u64CD\u4F5C\u65E0\u6CD5\u64A4\u9500\u3002";
        }
        details.append(element("strong", "\u4FDD\u7559\u7684\u6210\u679C\u4F4D\u7F6E"));
        if (value.directories?.length) {
          const locations = element("ul");
          for (const path of value.directories) locations.append(element("li", path));
          details.append(locations);
        } else {
          details.append(element("p", "\u672A\u627E\u5230\u5173\u8054\u76EE\u5F55\u3002\u5DF2\u53E6\u5B58\u7684\u6587\u4EF6\u4ECD\u5728\u539F\u4F4D\u7F6E\u3002", cls("muted")));
        }
        details.append(element("p", group ? `\u539F\u9879\u76EE\u3001\u5DE5\u4F5C\u6811\u3001\u5206\u652F\u548C\u672A\u63D0\u4EA4\u7684\u6539\u52A8\u90FD\u4F1A\u4FDD\u7559\u3002\u63D2\u4EF6\u7BA1\u7406\u7684\u76EE\u5F55\u53EF\u4ECE${worktreeCleanupLocation}\u7684\u300C\u6E05\u7406\u5DE5\u4F5C\u6811\u300D\u7EE7\u7EED\u5904\u7406\u3002` : "\u5DF2\u843D\u76D8\u7684\u6587\u4EF6\u548C\u5DE5\u4F5C\u6811\u5185\u7684\u672A\u63D0\u4EA4\u6539\u52A8\u4FDD\u7559\u5728\u539F\u4F4D\u7F6E\u3002", cls("muted")));
        if (groupImpact?.managedBranches?.length) {
          details.append(element("p", `\u4FDD\u7559\u7684\u672C\u5730\u5206\u652F\uFF1A${groupImpact.managedBranches.join("\u3001")}`));
        }
        if (value.workbenches?.length) details.append(element("p", `\u6D89\u53CA\u5DE5\u4F5C\u53F0\uFF1A${value.workbenches.join("\u3001")}`));
        status.before(details);
        confirm.disabled = false;
        if (needsPreview) {
          retry.remove();
          needsPreview = false;
          cancel.focus();
        }
      } catch (failure) {
        if (dialog.open) offerPreviewRetry(failure, group ? "\u65E0\u6CD5\u6838\u5BF9\u7EC4\u5408\u4F1A\u8BDD\u3002" : "\u65E0\u6CD5\u6838\u5BF9\u4F1A\u8BDD\u3002");
      } finally {
        retry.disabled = false;
      }
    }
  }
  return { open, dispose: () => dismissActive?.() };
}

// src/session-delete-dialog.ts
function createSessionDeleteDialog2(document, actions) {
  return createSessionDeleteDialog(document, actions, { hostName: "DSH", worktreeCleanupLocation: "\u9879\u76EE\u83DC\u5355" });
}
export {
  createSessionDeleteDialog2 as createSessionDeleteDialog
};
