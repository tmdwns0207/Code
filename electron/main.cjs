// MirrorStep Windows/Mac 데스크톱 앱 (Electron)
// 빌드된 웹앱(dist/)을 그대로 창에 띄운다. 영상·분석 데이터는 이 PC 안에만 저장된다.
const { app, BrowserWindow, net, powerSaveBlocker, protocol, shell, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// file:// 에서는 fetch가 막혀 사람 검출 모델(WASM·tflite)을 못 읽으므로 app:// 로 화면을 띄운다
const DIST = path.join(__dirname, '..', 'dist');
// GPU가 없거나 막힌 PC에서도 사람 검출(WebGL 사용)이 되도록 소프트웨어 WebGL 대체를 허용한다.
// 이 앱은 자기 파일만 띄우므로(외부 페이지 없음) 위험이 낮다. GPU가 있으면 하드웨어 WebGL을 쓴다.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

function createWindow() {
  const win = new BrowserWindow({
    width: 1316,
    height: 900,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: '#0d0e11',
    title: 'MirrorStep',
    icon: path.join(DIST, 'icon-512.png'),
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
    if (!url.startsWith('app:')) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  // F11 전체 화면 (거울 앞 모드용)
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });

  win.loadURL('app://mirrorstep/index.html');
  return win;
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // 유튜브 링크 재생: app:// 화면에서는 브라우저가 Referer를 보내지 않아 유튜브가 재생을 거부(오류 153)하므로
  // 유튜브 플레이어 요청에만 이 앱을 나타내는 주소를 Referer로 붙인다.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube.com/*', 'https://www.youtube-nocookie.com/*'] },
    (details, cb) => {
      const h = details.requestHeaders;
      if (!h.Referer && !h.referer) h.Referer = 'https://mirrorstep.app/';
      cb({ requestHeaders: h });
    },
  );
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
