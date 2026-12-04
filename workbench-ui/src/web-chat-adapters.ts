import { browserLink } from './adapters.js'

export interface WebChatDispatchResult {
  status: 'sent' | 'filled' | 'blocked' | 'unavailable' | 'uncertain' | 'fill-uncertain'
  message?: string
}

interface Provider {
  name: string
  url: string
  aliases?: readonly string[]
  chatPath: RegExp
  aliasChatPaths?: Readonly<Record<string, RegExp>>
  editors: readonly string[]
  sendControls: readonly string[]
  composerScope?: string
}

const sendLabels = [
  ':is(button, [role="button"]):is([aria-label="Send message" i], [aria-label="Send prompt" i], [aria-label="Send" i])',
  ':is(button, [role="button"]):is([aria-label="发送"], [aria-label="发送消息"], [aria-label="发送提示词"])',
]
const chatTextboxes = [
  '[contenteditable="true"][role="textbox"]',
  '[contenteditable="true"][aria-label*="message" i], [contenteditable="true"][aria-label*="消息"]',
]

const geminiSend = '.send-button.submit:not(.stop, .waiting, .processing-files, .transcription-waiting)'
const geminiSendContainer = '[data-test-id="send-button-container"]:not(.disabled)'

// A provider can send only through an identifiable chat control on a recognized chat route.
const providers: readonly Provider[] = [
  {
    name: 'ChatGPT', url: 'https://chatgpt.com/', aliases: ['https://chat.openai.com'],
    chatPath: /^\/(?:$|(?:c|g)(?:\/|$))/,
    editors: ['textarea[data-id="prompt-textarea"]', '#prompt-textarea[contenteditable="true"]',
      '[contenteditable="true"][data-testid="prompt-textarea"]', ...chatTextboxes],
    composerScope: 'form',
    sendControls: ['button[data-testid="send-button"]', ...sendLabels],
  },
  {
    name: 'Gemini', url: 'https://gemini.google.com/app',
    chatPath: /^\/(?:u\/\d+\/)?app(?:\/|$)/,
    editors: ['input-area-v2 rich-textarea .ql-editor[contenteditable="true"]', 'rich-textarea [contenteditable="true"]'],
    composerScope: 'input-area-v2',
    sendControls: [
      `${geminiSendContainer} button${geminiSend}`,
      `${geminiSendContainer} gem-icon-button${geminiSend} button[focusable]`,
      'button[data-testid="send-button"]:not(.send-button)', ...sendLabels,
    ],
  },
  {
    name: '豆包', url: 'https://www.doubao.com/chat/',
    chatPath: /^\/chat(?:\/|$)/,
    editors: ['textarea[data-testid="chat_input_input"]', 'textarea', ...chatTextboxes, '[contenteditable="true"]'],
    sendControls: ['button[data-testid="chat_input_send_button"], button#flow-end-msg-send',
      'button[data-testid="send-button"], button[data-testid="chat-send"]', ...sendLabels],
  },
  {
    name: 'Claude', url: 'https://claude.ai/new',
    chatPath: /^\/(?:new|chat|project)(?:\/|$)/,
    editors: ['[data-testid="prompt-textarea"] [contenteditable="true"]',
      '[contenteditable="true"][data-testid="prompt-textarea"], [data-testid="composer"] [contenteditable="true"]',
      '.tiptap.ProseMirror[contenteditable="true"]', '[contenteditable="true"][data-placeholder]', ...chatTextboxes],
    composerScope: '[data-testid="composer"], form',
    sendControls: ['button[data-testid="send-button"]', 'button[aria-label="Enviar mensaje" i]', ...sendLabels],
  },
  {
    name: 'Copilot', url: 'https://copilot.microsoft.com/', aliases: ['https://copilot.com'],
    chatPath: /^\/(?:$|chats?(?:\/|$))/,
    aliasChatPaths: { 'https://copilot.com': /^\/chat(?:\/[^/]+)?\/?$/ },
    editors: ['textarea#userInput, textarea#searchbox',
      'textarea[aria-label*="Copilot" i], textarea[placeholder*="Copilot" i]',
      'textarea[aria-label*="消息"], textarea[placeholder*="消息"]',
      '[contenteditable="true"][aria-label*="Copilot" i]', ...chatTextboxes],
    composerScope: 'form',
    sendControls: ['button[data-testid="send-button"], button[name="send"]', ...sendLabels,
      'button[aria-label="Submit" i], button[title="Submit" i]'],
  },
  {
    name: 'DeepSeek', url: 'https://chat.deepseek.com/',
    chatPath: /^\/(?:$|(?:a\/)?chat(?:\/|$))/,
    editors: ['textarea[name="search"]', 'textarea#chat-input', 'textarea', '[contenteditable="true"][data-placeholder]', ...chatTextboxes],
    composerScope: '._77cefa5',
    // The primary action reuses the same class for send, stop and loading.
    sendControls: [
      '._52c986b[role="button"]:has(svg path[d^="M8.3125 0.980206"]):not(.ds-button--disabled, .ds-button--loading)',
      'button[data-testid="send-button"], button[class*="SendButton"]', ...sendLabels,
    ],
  },
  {
    name: 'Kimi', url: 'https://www.kimi.com/', aliases: ['https://kimi.com', 'https://kimi.moonshot.cn'],
    chatPath: /^\/(?:$|(?:en|zh)\/?$|chat(?:\/(?!history(?:\/|$))[^/]+)?\/?$)/,
    editors: ['.chat-input-editor[contenteditable="true"]', 'textarea', ...chatTextboxes, '[contenteditable="true"][aria-label]'],
    composerScope: '[data-testid="chat-editor"]',
    // Kimi uses the same div for the send, stop and loading actions.
    sendControls: ['.send-button-container:not(.disabled, .stop, .loading):has(svg.send-icon:is([name="Send"], [name="Send_b"]))',
      'button[data-testid="chat-send"], button[data-icon="send"]', ...sendLabels],
  },
]

export const webChatPresets: readonly { name: string; url: string }[] = providers.map(({ name, url }) => ({ name, url }))

const customEditors = [
  'textarea[aria-label*="message" i], textarea[aria-label*="消息"], textarea[placeholder*="message" i], textarea[placeholder*="消息"]',
  ...chatTextboxes,
  'input[type="text"][aria-label*="message" i], input[type="text"][placeholder*="message" i]',
  'input[type="text"][aria-label*="消息"], input[type="text"][placeholder*="消息"]',
]
const loginPath = /(?:^|\/)(?:auth|authenticate|login|log-in|log_in|logon|oauth2?|register|sign-in|sign_in|signin|sign-up|sign_up|signup|sso)(?:[./]|$)/i

function readUrl(value: string): URL | undefined {
  const url = browserLink(value)
  return url ? new URL(url) : undefined
}

function permitsChatRoute(current: URL, routes: readonly { origin: string; path?: RegExp }[]): boolean {
  return !loginPath.test(current.pathname) && !loginPath.test(current.hash.slice(1).split('?')[0]) &&
    routes.some(({ origin, path }) => current.origin === origin && (!path || path.test(current.pathname)))
}

function destination(url: string) {
  const target = readUrl(url)
  const provider = target && providers.find(site =>
    target.origin === new URL(site.url).origin || site.aliases?.includes(target.origin))
  const origins = provider ? [new URL(provider.url).origin, ...provider.aliases ?? []] : target ? [target.origin] : []
  const routes = origins.map(origin => ({ origin, path: provider?.aliasChatPaths?.[origin] ?? provider?.chatPath }))
  // Navigating to a recognized chat can make filling possible, but cannot grant send permission.
  const autoSend = Boolean(provider?.sendControls.length && target && permitsChatRoute(target, routes))
  return { provider, origins, routes, autoSend }
}

export function getWebChatAdapter(url: string): { origins: readonly string[]; autoSend: boolean } {
  const { origins, autoSend } = destination(url)
  return { origins, autoSend }
}

export function canDispatchWebChat(configuredUrl: string, currentUrl: string): boolean {
  const current = readUrl(currentUrl)
  return Boolean(current && permitsChatRoute(current, destination(configuredUrl).routes))
}

/** Run in the attached top-level guest. Return `sent` only after trying its send control. */
export function buildWebChatDispatchScript(url: string, text: string, activeUrl: string, expiresAt = Date.now() + 8_000): string {
  const { provider, routes, autoSend } = destination(url)
  const chatRoute = routes.map(({ origin, path }) =>
    '(location.origin === ' + JSON.stringify(origin) + (path ? ' && ' + path + '.test(location.pathname)' : '') + ')',
  ).join(' || ') || 'false'
  return String.raw`(async () => {
    const permitted = () => window.top === window && (${chatRoute}) &&
      !${loginPath}.test(location.pathname) && !${loginPath}.test(location.hash.slice(1).split('?')[0]);
    const expectedUrl = ${JSON.stringify(activeUrl)};
    const expired = () => Date.now() >= ${JSON.stringify(expiresAt)};
    const navigation = window.navigation;
    const entry = navigation?.currentEntry?.key;
    let navigated = false;
    const stillCurrent = () => !navigated && location.href === expectedUrl && navigation?.currentEntry?.key === entry && !expired();
    const blocked = () => ({ status: 'blocked', message: '网页不在可填写的聊天页面' });
    const stopped = () => expired() ? { status: 'unavailable', message: '发送前已超时，请重试。' }
      : { status: 'blocked', message: '网页已切换，请核对当前会话后重试。' };
    const uncertain = () => ({ status: 'fill-uncertain', message: '请在网页内核对消息和草稿。' });
    if (!permitted()) return blocked();
    if (!stillCurrent()) return stopped();

    const text = ${JSON.stringify(text)};
    const visible = node => node.isConnected && node.getClientRects().length > 0 &&
      getComputedStyle(node).visibility === 'visible' && !node.closest('[hidden], [inert], [aria-hidden="true"]');
    const findUnique = (selectors, accepts) => {
      for (const selector of selectors) {
        const matches = Array.from(document.querySelectorAll(selector)).filter(accepts);
        if (matches.length) return matches.length === 1 ? matches[0] : undefined;
      }
    };
    const writable = node => visible(node) && !node.matches(':disabled, [readonly], [aria-disabled="true"]') &&
      !node.closest('form')?.querySelector('input[type="password"], input[autocomplete="one-time-code"]') &&
      (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement || node.isContentEditable);
    const editors = ${JSON.stringify(provider?.editors ?? customEditors)};
    const sendControls = ${JSON.stringify(autoSend && provider ? provider.sendControls : [])};
    const findEditor = () => {
      if (${Boolean(provider)}) return findUnique(editors, writable);
      const identified = Array.from(document.querySelectorAll(editors.join(','))).filter(writable);
      if (identified.length) return identified.length === 1 ? identified[0] : undefined;
      const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).filter(writable);
      if (candidates.length === 1) return candidates[0];
    };
    const target = findEditor();
    if (!target) return { status: 'unavailable', message: '未找到可用的聊天输入框。请进入聊天页面重试，或在网页内手动发送。' };
    const value = node => node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement
      ? node.value : node.innerText ?? node.textContent ?? '';
    if (value(target).trim()) return { status: 'unavailable', message: '输入框已有草稿' };
    if (!text.trim()) return { status: 'unavailable', message: '请输入消息' };
    if (target instanceof HTMLInputElement && /[\r\n]/.test(text)) {
      return { status: 'unavailable', message: '网页输入框只支持单行' };
    }

    const markNavigation = () => { navigated = true; };
    navigation?.addEventListener('navigate', markNavigation);
    try {
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (!setter) return { status: 'unavailable', message: '无法填写网页输入框' };
        if (!permitted()) return blocked();
        if (!stillCurrent()) return stopped();
        setter.call(target, text);
        target.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        target.focus();
        if (!permitted()) return blocked();
        if (!stillCurrent()) return stopped();
        if (!writable(target) || value(target).trim() || !target.contains(document.activeElement)) {
          return { status: 'unavailable', message: '网页输入框已变化' };
        }
        const selection = window.getSelection();
        if (!selection) return { status: 'unavailable', message: '无法填写网页输入框' };
        const range = document.createRange();
        range.selectNodeContents(target);
        selection.removeAllRanges();
        selection.addRange(range);
        if (!stillCurrent()) return stopped();
        if (!document.execCommand('insertText', false, text)) {
          return uncertain();
        }
      }
      if (!permitted() || !stillCurrent()) return uncertain();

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
      if (!containsDraft(writable(target) ? target : findEditor()) || !stillCurrent()) {
        return uncertain();
      }
      if (!sendControls.length) return { status: 'filled' };

      const scopeSelector = ${JSON.stringify(provider?.composerScope ?? '')};
      // Some composers render or enable the button asynchronously after input.
      for (const delay of [150, 150, 250, 350]) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (!permitted() || !stillCurrent()) return uncertain();
        const composer = writable(target) ? target : findEditor();
        if (!containsDraft(composer)) return uncertain();
        const scope = scopeSelector && composer.closest(scopeSelector);
        const form = composer.closest('form');
        // Outside an identified composer every eligible send control competes for the draft.
        const selectors = scope || form ? sendControls : [sendControls.join(',')];
        const control = findUnique(selectors, node => visible(node) &&
          !node.closest('dialog, [role="dialog"], [aria-disabled="true"]') &&
          !node.matches(':disabled, [data-disabled="true"]') && typeof node.click === 'function' &&
          (!scope || scope.contains(node)) && (!node.closest('form') || node.closest('form') === form));
        if (control) {
          if (!stillCurrent()) return uncertain();
          control.click();
          return { status: 'sent' };
        }
      }
      return { status: 'filled', message: '发送按钮不可用，请在网页内发送' };
    } finally {
      navigation?.removeEventListener('navigate', markNavigation);
    }
  })()`;
}
