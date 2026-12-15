const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hainbuchDesktop', {
  isDesktop: true,
  platform: process.platform,
  notify: (payload) => {
    try {
      ipcRenderer.send('hb-notify', {
        title: String(payload?.title || 'HAINBUCH Technical Advisor').slice(0, 120),
        body: String(payload?.body || '').slice(0, 300),
        force: Boolean(payload?.force),
      });
    } catch {}
  },
});
