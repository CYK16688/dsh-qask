const { randomUUID } = require('node:crypto');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const { dialog, session, shell } = require('electron');

const partition = 'qask-workbench-web-chat';
const channel = 'qask-workbench:web-guest';
const workspaceName = 'dsh-multipane:web-chat';
const protectedOrigins = new Map();
let chatSession;

function workbenchWindowPreferences() {
  return {
    preload: path.join(__dirname, 'web-guest-preload.cjs'),
    partition: 'persist:qask-workbench-shell',
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webviewTag: true,
    spellcheck: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Invalid URLs cannot be opened. */ }
}

function isLoopback(url) {
  const host = url.hostname;
  return host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));
}

function protectedUrl(url) {
  return protectedOrigins.has(url.origin) || (isLoopback(url) &&
    Array.from(protectedOrigins.keys()).some(origin => new URL(origin).port === url.port));
}

function getChatSession() {
  if (!chatSession) {
    chatSession = session.fromPartition(partition);
    chatSession.setPermissionCheckHandler(() => false);
    chatSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    chatSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    chatSession.on('will-download', event => event.preventDefault());
    chatSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const url = httpUrl(details.url);
      const document = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
      callback({ cancel: (url && protectedUrl(url)) || (document && details.url.startsWith('file:')) || false });
    });
  }
  return chatSession;
}

function releaseOrigin(origin) {
  const count = protectedOrigins.get(origin);
  if (count > 1) protectedOrigins.set(origin, count - 1);
  else protectedOrigins.delete(origin);
}

/** Install before loading the local workbench page. Additional backend origins can be reserved from web guests. */
function installWebGuestBridge(window, trustedUrl, { backendOrigins = [] } = {}) {
  const page = new URL(trustedUrl);
  page.hash = '';
  if (page.protocol !== 'file:' && (!httpUrl(page.href) || !isLoopback(page))) {
    throw new Error('The workbench window must load a local page.');
  }
  const owner = window.webContents;
  const guestSession = getChatSession();
  const reservations = new Map();
  const origins = new Set([page.href, ...backendOrigins].map(value => httpUrl(value)?.origin).filter(Boolean));
  for (const origin of origins) protectedOrigins.set(origin, (protectedOrigins.get(origin) ?? 0) + 1);

  function isWorkbenchUrl(value) {
    return typeof value === 'string' && value.split('#', 1)[0] === page.href;
  }

  function release(lease) {
    const reservation = reservations.get(lease);
    if (!reservation) return;
    reservations.delete(lease);
    clearTimeout(reservation.timer);
    if (reservation.guest && !reservation.guest.isDestroyed()) reservation.guest.close();
  }

  function trustedSender(event) {
    if (event.sender !== owner || event.senderFrame !== owner.mainFrame || !isWorkbenchUrl(event.senderFrame?.url)) {
      throw new Error('The web guest bridge is only available to the workbench.');
    }
  }

  owner.ipc.handle(`${channel}:pick-directory`, async event => {
    trustedSender(event);
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    return canceled ? undefined : filePaths[0];
  });
  owner.ipc.handle(`${channel}:acquire`, (event, workspace) => {
    trustedSender(event);
    if (workspace !== workspaceName) throw new Error('Unknown web chat workspace.');
    const lease = randomUUID();
    const timer = setTimeout(() => release(lease), 20_000);
    timer.unref();
    reservations.set(lease, { timer, attaching: false });
    return { lease, partition };
  });
  owner.ipc.handle(`${channel}:release`, (event, lease) => {
    trustedSender(event);
    release(lease);
  });

  owner.on('will-attach-webview', (event, preferences, parameters) => {
    const prefix = 'about:blank#';
    const lease = parameters.src?.startsWith(prefix) && parameters.src.slice(prefix.length);
    const reservation = reservations.get(lease);
    if (!isWorkbenchUrl(owner.getURL()) || !reservation || reservation.attaching || parameters.partition !== partition) {
      event.preventDefault();
      return;
    }
    reservation.attaching = true;
    delete preferences.preload;
    delete preferences.preloadURL;
    delete preferences.enableBlinkFeatures;
    delete preferences.disableBlinkFeatures;
    delete preferences.additionalArguments;
    Object.assign(preferences, {
      session: guestSession,
      partition,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      plugins: false,
      disablePopups: false,
    });
  });

  owner.on('did-attach-webview', (_event, guest) => {
    if (guest.session !== guestSession) {
      guest.close();
      return;
    }
    let lease;
    // Chromium may attach guests in a different order from the reservation requests.
    function bind(url) {
      if (lease || !url.startsWith('about:blank#')) return;
      const key = url.slice('about:blank#'.length);
      const reservation = reservations.get(key);
      if (!reservation?.attaching || reservation.guest) {
        guest.close();
        return;
      }
      lease = key;
      clearTimeout(reservation.timer);
      reservation.guest = guest;
    }

    const enforceNavigation = event => {
      const url = httpUrl(event.url);
      const auxiliary = !event.isMainFrame && /^(about:blank$|blob:|data:)/.test(event.url);
      if ((!url || protectedUrl(url)) && !auxiliary) event.preventDefault();
    };
    guest.on('will-frame-navigate', enforceNavigation);
    guest.on('will-redirect', enforceNavigation);
    guest.on('did-navigate', (_event, url) => bind(url));
    guest.once('dom-ready', () => {
      bind(guest.getURL());
      if (!lease) guest.close();
    });
    guest.once('destroyed', () => { if (lease) release(lease); });
    guest.setWindowOpenHandler(details => {
      const url = httpUrl(details.url);
      if (lease && reservations.has(lease) && url && !protectedUrl(url) && isWorkbenchUrl(owner.getURL())) {
        owner.send(`${channel}:open`, lease, url.href);
      }
      return { action: 'deny' };
    });
  });

  const keepWorkbenchPage = event => {
    if (!event.isMainFrame || !isWorkbenchUrl(event.url)) event.preventDefault();
  };
  owner.on('will-frame-navigate', keepWorkbenchPage);
  owner.on('will-redirect', keepWorkbenchPage);
  owner.setWindowOpenHandler(details => {
    const url = httpUrl(details.url);
    if (url && !protectedUrl(url) && isWorkbenchUrl(owner.getURL())) void shell.openExternal(url.href).catch(() => {});
    return { action: 'deny' };
  });
  owner.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isInPlace) for (const lease of reservations.keys()) release(lease);
  });
  owner.once('destroyed', () => {
    for (const lease of reservations.keys()) release(lease);
    for (const origin of origins) releaseOrigin(origin);
  });
}

module.exports = { workbenchWindowPreferences, installWebGuestBridge };
