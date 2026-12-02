const { contextBridge, ipcRenderer } = require('electron');

const channel = 'qask-workbench:web-guest';

contextBridge.exposeInMainWorld('dshDesktop', {
  pickDirectory: () => ipcRenderer.invoke(`${channel}:pick-directory`),
  browser: {
    acquire: workspace => ipcRenderer.invoke(`${channel}:acquire`, workspace),
    release: lease => ipcRenderer.invoke(`${channel}:release`, lease),
    onOpenRequested(lease, listener) {
      const receive = (_event, owner, url) => { if (owner === lease) listener(url); };
      ipcRenderer.on(`${channel}:open`, receive);
      return () => { ipcRenderer.off(`${channel}:open`, receive); };
    },
  },
});
