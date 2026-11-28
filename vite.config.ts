import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { viteSingleFile } from 'vite-plugin-singlefile';

// mode 'single' : HTML 파일 하나로 묶은 웹 링크용 빌드 (dist-single/index.html)
// 그 외        : PWA 빌드 (dist/) — 웹 배포와 Windows 앱(Electron)이 함께 쓴다
export default defineConfig(({ mode }) => {
  if (mode === 'single') {
    return {
      base: './',
      define: { __SINGLE_FILE__: 'true' },
      worker: { format: 'es' as const },
      plugins: [react(), viteSingleFile()],
      resolve: { alias: { 'virtual:pwa-register': fileURLToPath(new URL('./src/stubs/pwa-register.ts', import.meta.url)) } },
      build: { outDir: 'dist-single', emptyOutDir: true },
    };
  }
  return {
    // 상대 경로: Electron에서도 같은 빌드를 쓰도록
    base: './',
    define: { __SINGLE_FILE__: 'false' },
    // 검출 워커는 모듈 워커 (MediaPipe 모듈판 로더를 import로 불러옴)
    worker: { format: 'es' as const },
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png'],
        manifest: {
          name: 'MirrorStep',
          short_name: 'MirrorStep',
          description: '무대 영상을 멤버별로 나눠 거울모드·속도 조절·멤버 확대로 연습',
          lang: 'ko',
          theme_color: '#0d0e11',
          background_color: '#0d0e11',
          display: 'standalone',
          orientation: 'any',
          start_url: './',
          icons: [
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png}'],
          globIgnores: ['mediapipe/**'],
          // 사람 검출 모델·WASM(약 27MB)은 처음 쓸 때 받아 두고 이후 오프라인에서도 쓴다
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.includes('/mediapipe/'),
              handler: 'CacheFirst',
              options: { cacheName: 'mediapipe', expiration: { maxEntries: 10 } },
            },
          ],
        },
      }),
    ],
    server: { host: true },
    preview: { host: true },
  };
});
