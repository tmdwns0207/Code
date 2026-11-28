import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './styles.css';

// 서비스 워커(오프라인 설치)는 http(s)로 배포했을 때만. Windows 앱(file://)은 이미 오프라인이다.
if (location.protocol === 'https:' || location.hostname === 'localhost') registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
