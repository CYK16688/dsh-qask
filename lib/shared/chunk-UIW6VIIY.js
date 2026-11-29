import {
  browserLink
} from "./chunk-IBRBZ4H3.js";

// ../workbench-ui/src/web-chat-adapters.ts
var sendLabels = [
  ':is(button, [role="button"]):is([aria-label="Send message" i], [aria-label="Send prompt" i], [aria-label="Send" i])',
  ':is(button, [role="button"]):is([aria-label="\u53D1\u9001"], [aria-label="\u53D1\u9001\u6D88\u606F"], [aria-label="\u53D1\u9001\u63D0\u793A\u8BCD"])'
];
var chatTextboxes = [
  '[contenteditable="true"][role="textbox"]',
  '[contenteditable="true"][aria-label*="message" i], [contenteditable="true"][aria-label*="\u6D88\u606F"]'
];
var geminiSend = ".send-button.submit:not(.stop, .waiting, .processing-files, .transcription-waiting)";
var geminiSendContainer = '[data-test-id="send-button-container"]:not(.disabled)';
var providers = [
  {
    name: "ChatGPT",
    url: "https://chatgpt.com/",
    aliases: ["https://chat.openai.com"],
    chatPath: /^\/(?:$|(?:c|g)(?:\/|$))/,
    editors: [
      'textarea[data-id="prompt-textarea"]',
      '#prompt-textarea[contenteditable="true"]',
      '[contenteditable="true"][data-testid="prompt-textarea"]',
      ...chatTextboxes
    ],
    composerScope: "form",
    sendControls: ['button[data-testid="send-button"]', ...sendLabels]
  },
  {
    name: "Gemini",
    url: "https://gemini.google.com/app",
    chatPath: /^\/(?:u\/\d+\/)?app(?:\/|$)/,
    editors: ['input-area-v2 rich-textarea .ql-editor[contenteditable="true"]', 'rich-textarea [contenteditable="true"]'],
    composerScope: "input-area-v2",
    sendControls: [
      `${geminiSendContainer} button${geminiSend}`,
      `${geminiSendContainer} gem-icon-button${geminiSend} button[focusable]`,
      'button[data-testid="send-button"]:not(.send-button)',
      ...sendLabels
    ]
  },
  {
    name: "\u8C46\u5305",
    url: "https://www.doubao.com/chat/",
    chatPath: /^\/chat(?:\/|$)/,
    editors: ['textarea[data-testid="chat_input_input"]', "textarea", ...chatTextboxes, '[contenteditable="true"]'],
    sendControls: [
      'button[data-testid="chat_input_send_button"], button#flow-end-msg-send',
      'button[data-testid="send-button"], button[data-testid="chat-send"]',
      ...sendLabels
    ]
  },
  {
    name: "Claude",
    url: "https://claude.ai/new",
    chatPath: /^\/(?:new|chat|project)(?:\/|$)/,
    editors: [
      '[data-testid="prompt-textarea"] [contenteditable="true"]',
      '[contenteditable="true"][data-testid="prompt-textarea"], [data-testid="composer"] [contenteditable="true"]',
      '.tiptap.ProseMirror[contenteditable="true"]',
      '[contenteditable="true"][data-placeholder]',
      ...chatTextboxes
    ],
    composerScope: '[data-testid="composer"], form',
    sendControls: ['button[data-testid="send-button"]', 'button[aria-label="Enviar mensaje" i]', ...sendLabels]
  },
  {
    name: "Copilot",
    url: "https://copilot.microsoft.com/",
    aliases: ["https://copilot.com"],
    chatPath: /^\/(?:$|chats?(?:\/|$))/,
    aliasChatPaths: { "https://copilot.com": /^\/chat(?:\/[^/]+)?\/?$/ },
    editors: [
      "textarea#userInput, textarea#searchbox",
      'textarea[aria-label*="Copilot" i], textarea[placeholder*="Copilot" i]',
      'textarea[aria-label*="\u6D88\u606F"], textarea[placeholder*="\u6D88\u606F"]',
      '[contenteditable="true"][aria-label*="Copilot" i]',
      ...chatTextboxes
    ],
    composerScope: "form",
    sendControls: [
      'button[data-testid="send-button"], button[name="send"]',
      ...sendLabels,
      'button[aria-label="Submit" i], button[title="Submit" i]'
    ]
  },
  {
    name: "DeepSeek",
    url: "https://chat.deepseek.com/",
    chatPath: /^\/(?:$|(?:a\/)?chat(?:\/|$))/,
    editors: ['textarea[name="search"]', "textarea#chat-input", "textarea", '[contenteditable="true"][data-placeholder]', ...chatTextboxes],
    composerScope: "._77cefa5",
    // The primary action reuses the same class for send, stop and loading.
    sendControls: [
      '._52c986b[role="button"]:has(svg path[d^="M8.3125 0.980206"]):not(.ds-button--disabled, .ds-button--loading)',
      'button[data-testid="send-button"], button[class*="SendButton"]',
      ...sendLabels
    ]
  },
  {
    name: "Kimi",
    url: "https://www.kimi.com/",
    aliases: ["https://kimi.com", "https://kimi.moonshot.cn"],
    chatPath: /^\/(?:$|(?:en|zh)\/?$|chat(?:\/(?!history(?:\/|$))[^/]+)?\/?$)/,
    editors: ['.chat-input-editor[contenteditable="true"]', "textarea", ...chatTextboxes, '[contenteditable="true"][aria-label]'],
    composerScope: '[data-testid="chat-editor"]',
    // Kimi uses the same div for the send, stop and loading actions.
    sendControls: [
      '.send-button-container:not(.disabled, .stop, .loading):has(svg.send-icon:is([name="Send"], [name="Send_b"]))',
      'button[data-testid="chat-send"], button[data-icon="send"]',
      ...sendLabels
    ]
  }
];
var webChatPresets = providers.map(({ name, url }) => ({ name, url }));
var customEditors = [
  'textarea[aria-label*="message" i], textarea[aria-label*="\u6D88\u606F"], textarea[placeholder*="message" i], textarea[placeholder*="\u6D88\u606F"]',
  ...chatTextboxes,
  'input[type="text"][aria-label*="message" i], input[type="text"][placeholder*="message" i]',
  'input[type="text"][aria-label*="\u6D88\u606F"], input[type="text"][placeholder*="\u6D88\u606F"]'
];
var loginPath = /(?:^|\/)(?:auth|authenticate|login|log-in|log_in|logon|oauth2?|register|sign-in|sign_in|signin|sign-up|sign_up|signup|sso)(?:[./]|$)/i;
function readUrl(value) {
  const url = browserLink(value);
  return url ? new URL(url) : void 0;
}
function destination(url) {
  const target = readUrl(url);
  const provider = target && providers.find((site) => target.origin === new URL(site.url).origin || site.aliases?.includes(target.origin));
  const origins = provider ? [new URL(provider.url).origin, ...provider.aliases ?? []] : target ? [target.origin] : [];
  const routes = origins.map((origin) => ({ origin, path: provider?.aliasChatPaths?.[origin] ?? provider?.chatPath }));
  return { provider, origins, routes };
}
function getWebChatAdapter(url) {
  const { provider, origins } = destination(url);
  return { origins, autoSend: Boolean(provider && canDispatchWebChat(url, url)) };
}
function canDispatchWebChat(configuredUrl, currentUrl) {
  const current = readUrl(currentUrl);
  if (!current) return false;
  const { routes } = destination(configuredUrl);
  return !loginPath.test(current.pathname) && !loginPath.test(current.hash.slice(1).split("?")[0]) && routes.some(({ origin, path }) => current.origin === origin && (!path || path.test(current.pathname)));
}
function buildWebChatDispatchScript(url, text) {
  const { provider, routes } = destination(url);
  const chatRoute = routes.map(
    ({ origin, path }) => "(location.origin === " + JSON.stringify(origin) + (path ? " && " + path + ".test(location.pathname)" : "") + ")"
  ).join(" || ") || "false";
  return String.raw`(async () => {
    const permitted = () => window.top === window && (${chatRoute}) &&
      !${loginPath}.test(location.pathname) && !${loginPath}.test(location.hash.slice(1).split('?')[0]);
    const blocked = () => ({ status: 'blocked', message: '网页不在可填写的聊天页面' });
    const uncertain = () => ({ status: 'uncertain', message: '请在网页内核对消息和草稿。' });
    if (!permitted()) return blocked();

    const text = ${JSON.stringify(text)};
    const visible = node => node.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === 'visible' && !node.closest('[hidden], [inert], [aria-hidden="true"]');
    const findFirst = (selectors, accepts) => {
      for (const selector of selectors) {
        const node = Array.from(document.querySelectorAll(selector)).find(accepts);
        if (node) return node;
      }
    };
    const writable = node => visible(node) && !node.matches(':disabled, [readonly], [aria-disabled="true"]') &&
      !node.closest('form')?.querySelector('input[type="password"], input[autocomplete="one-time-code"]') &&
      (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement || node.isContentEditable);
    const editors = ${JSON.stringify(provider?.editors ?? customEditors)};
    const sendControls = ${JSON.stringify(provider?.sendControls ?? [])};
    const findEditor = () => {
      const identified = findFirst(editors, writable);
      if (identified || sendControls.length) return identified;
      const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).filter(writable);
      if (candidates.length === 1) return candidates[0];
    };
    const target = findEditor();
    if (!target) return { status: 'unavailable', message: '未找到可用的聊天输入框' };
    const value = node => node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement
      ? node.value : node.innerText ?? node.textContent ?? '';
    if (value(target).trim()) return { status: 'unavailable', message: '输入框已有草稿' };
    if (!text.trim()) return { status: 'unavailable', message: '请输入消息' };
    if (target instanceof HTMLInputElement && /[\r\n]/.test(text)) {
      return { status: 'unavailable', message: '网页输入框只支持单行' };
    }

    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (!setter) return { status: 'unavailable', message: '无法填写网页输入框' };
      if (!permitted()) return blocked();
      setter.call(target, text);
      target.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      target.focus();
      if (!permitted()) return blocked();
      if (!writable(target) || value(target).trim() || !target.contains(document.activeElement)) {
        return { status: 'unavailable', message: '网页输入框已变化' };
      }
      const selection = window.getSelection();
      if (!selection) return { status: 'unavailable', message: '无法填写网页输入框' };
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('insertText', false, text)) {
        return uncertain();
      }
    }
    if (!permitted()) return uncertain();

    const normalize = value => value.replace(/\r\n?/g, '\n');
    const expected = normalize(text);
    const containsDraft = node => {
      if (!node) return false;
      if (normalize(value(node)) === expected) return true;
      if (!node.isContentEditable) return false;
      // Chromium's innerText can add blank lines for div/br pairs. The
      // selection string uses the same line breaks as copying the draft.
      const selection = window.getSelection();
      if (!selection) return false;
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      const range = document.createRange();
      range.selectNodeContents(node);
      try {
        selection.removeAllRanges();
        selection.addRange(range);
        return normalize(selection.toString()) === expected;
      } finally {
        selection.removeAllRanges();
        if (anchorNode?.isConnected && focusNode?.isConnected) {
          selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
        }
      }
    };
    if (!containsDraft(writable(target) ? target : findEditor())) {
      return uncertain();
    }
    if (!sendControls.length) return { status: 'filled' };

    const scopeSelector = ${JSON.stringify(provider?.composerScope ?? "")};
    // Some composers render or enable the button asynchronously after input.
    for (const delay of [150, 150, 250, 350]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (!permitted()) return uncertain();
      const composer = writable(target) ? target : findEditor();
      if (!containsDraft(composer)) return uncertain();
      const scope = scopeSelector && composer.closest(scopeSelector);
      const form = composer.closest('form');
      const control = findFirst(sendControls, node => visible(node) &&
        !node.closest('dialog, [role="dialog"], [aria-disabled="true"]') &&
        !node.matches(':disabled, [data-disabled="true"]') && typeof node.click === 'function' &&
        (!scope || scope.contains(node)) && (!node.closest('form') || node.closest('form') === form));
      if (control) {
        control.click();
        return { status: 'sent' };
      }
    }
    return { status: 'filled', message: '发送按钮不可用，请在网页内发送' };
  })()`;
}

export {
  webChatPresets,
  getWebChatAdapter,
  canDispatchWebChat,
  buildWebChatDispatchScript
};
