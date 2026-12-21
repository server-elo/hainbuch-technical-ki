import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import ErrorBoundary from './ErrorBoundary.tsx';
import { isNativeMobile } from './lib/nativeMobile.ts';
import { isTauriDesktop } from './lib/notifications.ts';
import './index.css';

// Register PWA Service Worker ONLY in regular web browsers / installed PWAs —
// never inside Capacitor Android/iOS WebViews or Tauri Desktop where local asset bundling handles caching.
if (
  !isNativeMobile() &&
  !isTauriDesktop() &&
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' || location.hostname === 'localhost')
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
