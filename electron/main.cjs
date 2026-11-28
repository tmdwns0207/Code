// MirrorStep Windows/Mac 데스크톱 앱 (Electron)
// 빌드된 웹앱(dist/)을 그대로 창에 띄운다. 영상·분석 데이터는 이 PC 안에만 저장된다.
const { app, BrowserWindow, powerSaveBlocker, shell, session } = require('electron');
const path = require('node:path');

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

function createWindow() {
  const win = new BrowserWindow({
    width: 1316,
    height: 900,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: '#0d0e11',
    title: 'MirrorStep',
    icon: path.join(__dirname, '..', 'dist', 'icon-512.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 외부 링크는 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  // F11 전체 화면 (거울 앞 모드용)
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });

  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  // 거울 앞에서 연습하는 동안 화면이 꺼지지 않게 (앱이 열려 있는 동안)
  powerSaveBlocker.start('prevent-display-sleep');
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
