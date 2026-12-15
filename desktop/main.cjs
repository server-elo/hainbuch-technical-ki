const { app, BrowserWindow, Menu, shell, session, dialog, ipcMain, Notification } = require('electron');
const path = require('path');

// Required on Windows 10/11 so native Toast notifications display with app name & icon
if (process.platform === 'win32') {
  app.setAppUserModelId('de.hainbuch.technicaladvisor');
}

process.on('uncaughtException', (err) => {
  try {
    dialog.showErrorBox('HAINBUCH Technical Advisor — Startfehler', String(err && (err.stack || err.message) || err));
  } catch {}
});

const APP_URL = process.env.HAINBUCH_APP_URL || 'https://hainbuchki.web.app';
const APP_ORIGIN = new URL(APP_URL).origin;
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

let mainWindow = null;

// Single-instance lock so clicking the desktop icon focuses the running window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: 'HAINBUCH Technical Advisor',
          submenu: [
            { role: 'about', label: 'Über HAINBUCH Technical Advisor' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit', label: 'Beenden' },
          ],
        }]
      : []),
    {
      label: 'Datei',
      submenu: [
        {
          label: 'Neu laden',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow && mainWindow.loadURL(APP_URL),
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Schließen' } : { role: 'quit', label: 'Beenden' },
      ],
    },
    {
      label: 'Bearbeiten',
      submenu: [
        { role: 'undo', label: 'Rückgängig' },
        { role: 'redo', label: 'Wiederholen' },
        { type: 'separator' },
        { role: 'cut', label: 'Ausschneiden' },
        { role: 'copy', label: 'Kopieren' },
        { role: 'paste', label: 'Einfügen' },
        { role: 'selectAll', label: 'Alles auswählen' },
      ],
    },
    {
      label: 'Ansicht',
      submenu: [
        { role: 'resetZoom', label: 'Standardgröße' },
        { role: 'zoomIn', label: 'Vergrößern' },
        { role: 'zoomOut', label: 'Verkleinern' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Vollbild' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'HAINBUCH Technical Advisor',
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  // Grant microphone & notification access cleanly inside our own origin
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL() || '';
    if (
      url.startsWith(APP_ORIGIN) &&
      (permission === 'media' || permission === 'audioCapture' || permission === 'notifications' || permission === 'clipboard-sanitized-write')
    ) {
      return callback(true);
    }
    return callback(false);
  });

  // Keep app navigation inside window; open PDFs, hainbuch.com, shop links in system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        shell.openExternal(url);
      }
    } catch {}
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(APP_ORIGIN) && !url.startsWith('file://')) {
      event.preventDefault();
      try {
        const parsed = new URL(url);
        if (ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
          shell.openExternal(url);
        }
      } catch {}
    }
  });

  // Friendly offline fallback screen if PC has no internet connection
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3 && validatedURL && validatedURL.startsWith('http')) {
      mainWindow.loadFile(path.join(__dirname, 'offline.html'));
    }
  });

  mainWindow.loadURL(APP_URL);
  mainWindow.on('focus', () => {
    if (process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.flashFrame(false); } catch {}
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showDesktopNotification(payload) {
  try {
    if (!Notification.isSupported()) return;
    const force = Boolean(payload && payload.force);
    const hasWin = Boolean(mainWindow && !mainWindow.isDestroyed());
    const isFocused = Boolean(hasWin && mainWindow.isFocused() && !mainWindow.isMinimized() && mainWindow.isVisible());
    if (!force && isFocused) return;

    const title = String((payload && payload.title) || 'HAINBUCH Technical Advisor').slice(0, 120);
    const body = String((payload && payload.body) || '').slice(0, 300);

    const n = new Notification({
      title,
      body,
      icon: path.join(__dirname, 'assets', 'icon.png'),
      silent: false,
    });
    n.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
    n.show();

    if (!isFocused && hasWin) {
      if (process.platform === 'win32') {
        try { mainWindow.flashFrame(true); } catch {}
      } else if (process.platform === 'darwin') {
        try { app.dock?.bounce('informational'); } catch {}
      }
    }
  } catch { /* ignore notification errors */ }
}

ipcMain.on('hb-notify', (_event, payload) => {
  showDesktopNotification(payload);
});

app.whenReady().then(() => {
  app.setName('HAINBUCH Technical Advisor');
  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
