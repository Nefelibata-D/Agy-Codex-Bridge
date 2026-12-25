import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

declare global {
  interface Window {
    __agyMountReactApp?: (container: HTMLElement) => () => void;
  }
}

window.__agyMountReactApp = (container: HTMLElement) => {
  const root = ReactDOM.createRoot(container);
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
  return () => root.unmount();
};

const standaloneRoot = document.getElementById('root');
if (standaloneRoot && !window.location.protocol.startsWith('app:')) {
  window.__agyMountReactApp(standaloneRoot);
}
