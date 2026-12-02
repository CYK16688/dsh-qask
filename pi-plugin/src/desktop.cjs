const { app, BrowserWindow } = require('electron');
const { installWebGuestBridge, workbenchWindowPreferences } = require('./web-guest.cjs');

app.whenReady().then(async () => {
  const url = process.argv[2];
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 600,
    minHeight: 420,
    title: '请外援',
    webPreferences: workbenchWindowPreferences(),
  });
  installWebGuestBridge(window, url);
  await window.loadURL(url);
}).catch(error => {
  console.error(error.message);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
