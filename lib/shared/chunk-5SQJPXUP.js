import {
  platformName
} from "./chunk-VUQK5XXH.js";

// ../workbench-ui/src/broadcast-composer.ts
var MAX_BROADCAST_FILES = 16;
var UPLOAD_TIMEOUT_MS = 6e4;
function imageMediaType(type) {
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp" || type === "image/gif") return type;
}
function fileLabel({ file }) {
  return file.name || (imageMediaType(file.type) ? "\u56FE\u7247" : "\u6587\u4EF6");
}
async function uploadAttachment(service, sessionId, file, signal) {
  if (signal?.aborted) throw new Error("\u9644\u4EF6\u4E0A\u4F20\u5DF2\u53D6\u6D88");
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("\u9644\u4EF6\u4E0A\u4F20\u5DF2\u53D6\u6D88"));
  signal?.addEventListener("abort", cancel, { once: true });
  const deadline = setTimeout(() => controller.abort(new Error("\u4E0A\u4F20\u9644\u4EF6\u8D85\u65F6\uFF0C\u53EF\u8865\u53D1\u672C\u6B21\u5E7F\u64AD\u3002")), UPLOAD_TIMEOUT_MS);
  try {
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    const mediaType = imageMediaType(file.type);
    return await Promise.race([cancelled, mediaType ? service.uploadImage(sessionId, file, mediaType, file.name || void 0, controller.signal) : service.upload(sessionId, file, file.name || void 0, controller.signal)]);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", cancel);
  }
}
async function prepareBroadcastAttachments(service, targets, files, signal, onProgress, onTargetReady) {
  const attachmentReceipts = /* @__PURE__ */ Object.create(null);
  const errors = /* @__PURE__ */ Object.create(null);
  if (!files.length) return { attachmentReceipts, errors };
  const total = files.length * targets.length;
  let completed = 0;
  let next = 0;
  onProgress?.(completed, total);
  async function uploadTargets() {
    while (next < targets.length) {
      const target = targets[next++];
      const receipts = [];
      try {
        if (!service) throw new Error(platformName() + " \u9644\u4EF6\u4E0A\u4F20\u4E0D\u53EF\u7528");
        if (files.length > MAX_BROADCAST_FILES) throw new Error(`\u6700\u591A\u53D1\u9001 ${MAX_BROADCAST_FILES} \u4E2A\u9644\u4EF6`);
        for (const attachment of files) {
          const result = await uploadAttachment(service, target.sessionId, attachment.file, signal);
          if (!result.ok) throw new Error(`${fileLabel(attachment)}\uFF1A${result.error.message}`);
          if (!result.value.receiptId) throw new Error(`${fileLabel(attachment)}\uFF1A${platformName()} \u672A\u8FD4\u56DE\u4E0A\u4F20\u51ED\u636E`);
          receipts.push(result.value.receiptId);
          onProgress?.(++completed, total);
        }
        attachmentReceipts[target.id] = receipts;
      } catch (error) {
        errors[target.id] = error instanceof Error ? error.message : String(error);
      }
      onTargetReady?.(target.id, attachmentReceipts[target.id], errors[target.id]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(targets.length, 2) }, uploadTargets));
  return { attachmentReceipts, errors };
}
function broadcastSuggestionToken(text, caret, skillPrefix = "") {
  const before = text.slice(0, caret);
  const quoted = /(?:^|\s)@"([^"\r\n]*)$/u.exec(before);
  const plain = /(?:^|\s)([/@])([^\s"]*)$/u.exec(before);
  if (!quoted && !plain) return;
  const rawQuery = quoted ? quoted[1] : plain[2];
  const kind = quoted || plain?.[1] === "@" ? "file" : "skill";
  const fixedPrefix = kind === "skill" && rawQuery.startsWith(skillPrefix) ? skillPrefix : "";
  const query = rawQuery.slice(fixedPrefix.length);
  if (kind === "skill" && !/^[\p{L}\p{N}_-]*$/u.test(query)) return;
  const suffix = text.slice(caret);
  let tail;
  if (quoted) tail = /^[^"\r\n]*"/u.exec(suffix)?.[0];
  else if (kind === "skill") {
    const rest = !fixedPrefix && skillPrefix.startsWith(rawQuery) ? skillPrefix.slice(rawQuery.length) : "";
    const prefixTail = rest && suffix.startsWith(rest) ? rest : "";
    tail = prefixTail + /^[\p{L}\p{N}_-]*/u.exec(suffix.slice(prefixTail.length))[0];
  } else tail = /^[^\s"，。；：！？,;!?]*/u.exec(suffix)?.[0].replace(/[.:]+$/u, "");
  return { kind, query, start: caret - rawQuery.length - (quoted ? 2 : 1), end: caret + (tail?.length ?? 0) };
}
var cls = (part) => `dsh-broadcast__${part}`;
var iconPath = {
  add: "M12 5v14M5 12h14",
  close: "m6 6 12 12M18 6 6 18",
  compare: "M4 5h16v14H4zM9 5v14M15 5v14",
  collapse: "m7 10 5 5 5-5",
  document: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9m-6-6 6 6m-6-6v6h6M8 13h8m-8 4h8",
  history: "M3 12a9 9 0 1 1 2.64 6.36M3 6v6h6m3-5v5l3 2",
  send: "M12 19V5m-6 6 6-6 6 6"
};
function createBroadcastComposer(React, suggestions, VoiceInput) {
  const h = React.createElement;
  let menuCount = 0;
  let fileId = 0;
  function icon(kind) {
    return h(
      "svg",
      {
        className: cls("icon"),
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.7,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true
      },
      h("path", { d: iconPath[kind] })
    );
  }
  function Attachment({ attachment, busy, remove }) {
    const [preview, setPreview] = React.useState("");
    React.useEffect(() => {
      if (!imageMediaType(attachment.file.type) || typeof URL.createObjectURL !== "function") return;
      const url = URL.createObjectURL(attachment.file);
      setPreview(url);
      return () => URL.revokeObjectURL(url);
    }, [attachment.file]);
    const label = fileLabel(attachment);
    return h(
      "li",
      { className: cls("attachment"), title: label },
      preview ? h("img", { className: cls("preview"), src: preview, alt: "" }) : icon("document"),
      h("span", { className: cls("filename") }, label),
      h("button", {
        type: "button",
        className: cls("remove"),
        disabled: busy,
        "aria-label": `\u79FB\u9664\u9644\u4EF6 ${label}`,
        onClick: remove
      }, icon("close"))
    );
  }
  return function BroadcastComposer(props) {
    const {
      text,
      files,
      busy,
      sendBlocked,
      recipients,
      selectedPaneIds,
      attachmentProgress,
      audienceLabel,
      textOnly,
      nativeInput,
      onCollapse,
      compare,
      onOpenBroadcastHistory,
      onSelectRecipient,
      onTextChange,
      onFilesChange,
      onSend
    } = props;
    const compareLabel = compare?.scope === "latest" ? "\u5BF9\u6BD4\u6700\u65B0\u7ED3\u679C" : "\u5BF9\u6BD4\u672C\u8F6E";
    const chooser = React.useRef(null);
    const editor = React.useRef(null);
    const [limitNotice, setLimitNotice] = React.useState(false);
    const [dragging, setDragging] = React.useState(false);
    const [voiceActive, setVoiceActive] = React.useState(false);
    React.useEffect(() => {
      if (!voiceActive || !props.onVoiceActiveChange) return;
      props.onVoiceActiveChange(true);
      return () => props.onVoiceActiveChange?.(false);
    }, [voiceActive, props.onVoiceActiveChange]);
    const draftTarget = React.useRef({ busy, onTextChange });
    draftTarget.current = { busy, onTextChange };
    const voiceSession = !textOnly && !nativeInput && recipients[0]?.sessionId;
    const sendLabel = textOnly ? "\u5E7F\u64AD\u5230\u9009\u4E2D\u7F51\u9875" : (selectedPaneIds.length === recipients.length ? "\u53D1\u9001\u7ED9\u5168\u90E8" : "\u53D1\u9001\u7ED9\u9009\u4E2D") + (audienceLabel ?? "\u4F1A\u8BDD");
    React.useEffect(() => {
      if (!editor.current) return;
      editor.current.style.height = "auto";
      editor.current.style.height = `${Math.min(editor.current.scrollHeight, 144)}px`;
    }, [text]);
    const [caret, setCaret] = React.useState(null);
    const [composing, setComposing] = React.useState(false);
    const [dismissed, setDismissed] = React.useState("");
    const [active, setActive] = React.useState(0);
    const [matches, setMatches] = React.useState(null);
    const menuId = React.useRef("");
    if (!menuId.current) menuId.current = "qask-broadcast-suggestions-" + ++menuCount;
    const token = suggestions && !textOnly && !nativeInput && !busy && !composing && caret !== null ? broadcastSuggestionToken(text, caret, suggestions.skillPrefix) : void 0;
    const sessions = token ? selectedPaneIds.map((id) => recipients.find((item) => item.id === id)?.sessionId) : [];
    const key = token && sessions.length && sessions.every(Boolean) ? JSON.stringify([token, sessions]) : "";
    const open = Boolean(key && key !== dismissed);
    const enabled = !open && !busy && !sendBlocked && !voiceActive && selectedPaneIds.length > 0 && (text.trim() !== "" || files.length > 0);
    const current = open && matches?.key === key ? matches : void 0;
    const items = current?.items ?? [];
    const rowId = (index) => menuId.current + "-" + index;
    React.useEffect(() => {
      if (!open || !suggestions || !token) return;
      const abort = new AbortController();
      setActive(0);
      setMatches(null);
      const timer = setTimeout(async () => {
        try {
          const items2 = await suggestions.search(token.kind, token.query, sessions, abort.signal);
          if (!abort.signal.aborted) setMatches({ key, items: items2 });
        } catch {
          if (!abort.signal.aborted) setMatches({ key, items: [], failed: true });
        }
      }, 80);
      return () => {
        clearTimeout(timer);
        abort.abort();
      };
    }, [open, key]);
    React.useEffect(() => {
      if (items[active]) editor.current?.ownerDocument?.getElementById(rowId(active))?.scrollIntoView?.({ block: "nearest" });
    }, [current, active]);
    function readCaret(input) {
      if (suggestions && !textOnly && !nativeInput) setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : null);
    }
    const inputActions = {
      captureInsertion() {
        const input = editor.current;
        return { draft: input?.value ?? "", start: input?.selectionStart ?? 0, end: input?.selectionEnd ?? 0 };
      },
      insertText(transcript, span) {
        const input = editor.current;
        if (!input || !transcript || draftTarget.current.busy || input.value !== span.draft) return false;
        input.setRangeText(transcript, span.start, span.end, "end");
        draftTarget.current.onTextChange(input.value);
        input.focus();
        readCaret(input);
        return true;
      }
    };
    function choose(item) {
      const input = editor.current;
      if (!input || !token || !open || input.value !== text || input.selectionStart !== caret || input.selectionEnd !== caret) return;
      const directory = item.kind === "directory";
      const space = !directory && !/^\s/u.test(text.slice(token.end)) ? " " : "";
      input.setRangeText(item.insertText + space, token.start, token.end, "end");
      input.focus();
      const nextCaret = token.start + item.insertText.length + (directory ? 0 : 1);
      input.setSelectionRange(nextCaret, nextCaret);
      setCaret(nextCaret);
      setDismissed(key);
      onTextChange(input.value);
    }
    function suggestionKey(event) {
      if (!open) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(key);
        return true;
      }
      if (event.altKey || event.shiftKey) return false;
      const command = event.metaKey || event.ctrlKey;
      if (event.key === "Enter" || event.key === "Tab" && !command && items.length) {
        event.preventDefault();
        if (!command && !event.repeat && items[active]) choose(items[active]);
        return true;
      }
      if (command) return false;
      if (items.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        setActive((previous) => (previous + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        return true;
      }
      return false;
    }
    function add(picked) {
      if (busy || !picked.length) return;
      const available = MAX_BROADCAST_FILES - files.length;
      const attachments = Array.from(picked).slice(0, available).map((file) => ({ id: `broadcast-file-${++fileId}`, file }));
      setLimitNotice(picked.length > available);
      if (attachments.length) onFilesChange([...files, ...attachments]);
    }
    function submit(event, mode) {
      event.preventDefault();
      if (enabled && !event.repeat) onSend(mode);
    }
    return h(
      "form",
      {
        className: "dsh-broadcast",
        "aria-label": textOnly ? "\u7F51\u9875\u5E7F\u64AD\u8F93\u5165\u6846" : "\u5E7F\u64AD\u8F93\u5165\u6846",
        "data-dragging": dragging ? "true" : void 0,
        onSubmit: (event) => {
          if (event.nativeEvent?.submitter?.closest?.("[data-broadcast-voice]")) {
            event.preventDefault();
            return;
          }
          submit(event, "queue");
        },
        onDragOver: (event) => {
          if (!Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = busy || textOnly ? "none" : "copy";
          setDragging(!busy && !textOnly);
        },
        onDragLeave: (event) => {
          if (!event.relatedTarget?.nodeType || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
        },
        onDrop: (event) => {
          const picked = event.dataTransfer?.files;
          if (!picked?.length) return;
          event.preventDefault();
          setDragging(false);
          if (!textOnly) add(picked);
        }
      },
      files.length > 0 && h(
        "ul",
        { className: cls("attachments"), "aria-label": "\u5E7F\u64AD\u9644\u4EF6" },
        ...files.map((attachment) => h(Attachment, { key: attachment.id, attachment, busy, remove: () => {
          setLimitNotice(false);
          onFilesChange(files.filter((item) => item.id !== attachment.id));
        } }))
      ),
      open && h(
        suggestions?.MenuSurface ?? "div",
        { className: cls("suggestions"), onMouseDown: (event) => event.preventDefault() },
        h(
          "div",
          { id: menuId.current, role: "listbox", "aria-label": token?.kind === "skill" ? "\u6280\u80FD\u5019\u9009" : "\u6587\u4EF6\u5019\u9009" },
          ...items.map((item, index) => h(
            "div",
            {
              key: item.insertText,
              role: "option",
              id: rowId(index),
              "aria-selected": index === active,
              className: cls("suggestion"),
              onMouseEnter: () => setActive(index),
              onClick: () => choose(item)
            },
            token?.kind === "file" && suggestions?.ReferenceIconRegular && h(
              suggestions.ReferenceIconRegular,
              { kind: item.kind === "directory" ? "folder" : "file", size: 14 }
            ),
            h("span", null, item.label),
            item.description && h("small", null, item.description)
          ))
        ),
        !items.length && h("div", { role: "status", className: cls("suggestion-status") }, !current ? "\u6B63\u5728\u67E5\u627E\u2026" : current.failed ? "\u6682\u65F6\u65E0\u6CD5\u8BFB\u53D6\u5019\u9009" : token?.kind === "skill" ? "\u6240\u9009\u7A97\u53E3\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD" : "\u6240\u9009\u7A97\u53E3\u6CA1\u6709\u5339\u914D\u7684\u6587\u4EF6")
      ),
      h("textarea", {
        className: cls("editor"),
        "data-composer-input": nativeInput ? "" : void 0,
        "aria-label": nativeInput ? "\u4F1A\u8BDD\u6D88\u606F" : textOnly ? "\u7F51\u9875\u5E7F\u64AD\u6D88\u606F" : "\u5E7F\u64AD\u6D88\u606F",
        "aria-keyshortcuts": "Meta+Enter Control+Enter",
        "aria-description": textOnly ? "\u5DF2\u9002\u914D\u7684\u7F51\u7AD9\u4F1A\u5C1D\u8BD5\u53D1\u9001\uFF0C\u81EA\u5B9A\u4E49\u7F51\u7AD9\u53EA\u586B\u5165\u3002" : audienceLabel ? "\u53D1\u9001\u7ED9\u9009\u4E2D\u7684" + audienceLabel : void 0,
        placeholder: nativeInput ? "\u53D1\u9001\u6D88\u606F\u2026" : textOnly ? "\u5E7F\u64AD\u5230\u9009\u4E2D\u7684\u7F51\u9875\u2026" : audienceLabel ? "\u8FFD\u95EE" + audienceLabel + "\u2026" : "\u5E7F\u64AD\u6D88\u606F\u2026",
        rows: 1,
        ref: editor,
        "aria-autocomplete": suggestions && !textOnly && !nativeInput ? "list" : void 0,
        "aria-controls": open ? menuId.current : void 0,
        "aria-activedescendant": items[active] ? rowId(active) : void 0,
        value: text,
        readOnly: busy,
        onChange: (event) => {
          readCaret(event.currentTarget);
          setDismissed("");
          onTextChange(event.currentTarget.value);
        },
        onSelect: (event) => readCaret(event.currentTarget),
        onFocus: (event) => {
          readCaret(event.currentTarget);
          setDismissed("");
        },
        onBlur: () => {
          setCaret(null);
          setComposing(false);
        },
        onCompositionStart: () => setComposing(true),
        onCompositionEnd: (event) => {
          setComposing(false);
          readCaret(event.currentTarget);
        },
        onKeyDown: (event) => {
          if (composing || event.nativeEvent?.isComposing || event.keyCode === 229 || suggestionKey(event)) return;
          if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey && event.metaKey) return;
          submit(event, event.metaKey || event.ctrlKey ? "steer" : "queue");
        },
        onPaste: textOnly ? void 0 : (event) => {
          const picked = event.clipboardData?.files;
          if (!picked?.length || busy) return;
          event.preventDefault();
          add(picked);
          const pastedText = event.clipboardData.getData("text/plain");
          if (pastedText) {
            const { selectionStart, selectionEnd } = event.currentTarget;
            onTextChange(text.slice(0, selectionStart) + pastedText + text.slice(selectionEnd));
          }
        }
      }),
      limitNotice && h("div", { className: cls("status"), role: "status" }, `\u6700\u591A\u6DFB\u52A0 ${MAX_BROADCAST_FILES} \u4E2A\u9644\u4EF6\u3002`),
      h(
        "div",
        { className: cls("actions") },
        !textOnly && h("input", {
          type: "file",
          hidden: true,
          multiple: true,
          ref: chooser,
          "aria-label": "\u5E7F\u64AD\u9644\u4EF6\u6587\u4EF6",
          onChange: (event) => {
            add(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
          }
        }),
        !textOnly && h("button", {
          type: "button",
          className: cls("add"),
          title: "\u6DFB\u52A0\u6587\u4EF6\u6216\u56FE\u7247",
          "aria-label": "\u6DFB\u52A0\u6587\u4EF6\u6216\u56FE\u7247",
          disabled: busy || files.length >= MAX_BROADCAST_FILES,
          onClick: () => chooser.current?.click()
        }, icon("add")),
        compare && h("button", {
          type: "button",
          className: cls("compare"),
          title: compare.scope === "latest" ? "\u5BF9\u6BD4\u5404\u7A97\u53E3\u7684\u6700\u65B0\u7ED3\u679C" : "\u5BF9\u6BD4\u6700\u8FD1\u4E00\u8F6E\u5404\u7A97\u53E3\u7684\u7ED3\u679C",
          "aria-label": compareLabel,
          onClick: compare.onClick
        }, icon("compare"), compareLabel),
        onOpenBroadcastHistory && h("button", {
          type: "button",
          className: cls("tool"),
          "aria-label": "\u5E7F\u64AD\u8BB0\u5F55",
          title: "\u5E7F\u64AD\u8BB0\u5F55",
          onClick: onOpenBroadcastHistory
        }, icon("history")),
        onCollapse && h("button", {
          type: "button",
          className: cls("tool"),
          "aria-expanded": true,
          "aria-label": "\u6536\u8D77\u5E7F\u64AD\u680F",
          title: "\u6536\u8D77\u5E95\u90E8\u5E7F\u64AD\u680F\uFF0C\u7ED9\u7A97\u53E3\u817E\u51FA\u7A7A\u95F4",
          onClick: onCollapse
        }, icon("collapse")),
        attachmentProgress && h(
          "span",
          { className: cls("status"), role: "status" },
          `\u4E0A\u4F20\u9644\u4EF6 ${attachmentProgress.completed}/${attachmentProgress.total}`
        ),
        h(
          "div",
          { className: cls("target") },
          h(
            "div",
            { className: cls("recipient-list"), role: "group", "aria-label": "\u5E7F\u64AD\u5BF9\u8C61" },
            ...recipients.map((pane) => h(
              "label",
              { key: pane.id, className: cls("recipient-option"), title: pane.title },
              h("input", {
                type: "checkbox",
                className: "dsh-multipane__checkbox",
                "aria-label": "\u5E7F\u64AD\u7ED9 " + pane.title,
                checked: selectedPaneIds.includes(pane.id),
                disabled: busy,
                onChange: (event) => onSelectRecipient(pane.id, event.currentTarget.checked)
              }),
              h("span", null, pane.title)
            ))
          ),
          VoiceInput && voiceSession && h(
            "div",
            { className: cls("voice"), "data-broadcast-voice": "", "data-active": voiceActive || void 0 },
            h(VoiceInput, { sessionId: voiceSession, locked: busy, onActiveChange: setVoiceActive, inputActions })
          ),
          h("button", {
            type: "submit",
            className: cls("send"),
            title: sendBlocked ?? (textOnly ? sendLabel : `${sendLabel}\uFF08\u6392\u961F\uFF09`),
            "aria-label": sendLabel,
            disabled: !enabled
          }, icon("send"))
        )
      )
    );
  };
}

export {
  MAX_BROADCAST_FILES,
  prepareBroadcastAttachments,
  broadcastSuggestionToken,
  createBroadcastComposer
};
