import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

declare global {
  interface Window {
    __agyMountReactApp?: (container: HTMLElement, taskId?: string | null) => () => void;
  }
}

window.__agyMountReactApp = (container, taskId) => {
  const root = ReactDOM.createRoot(container);
  root.render(
    <React.StrictMode>
      <App initialTaskId={taskId} />
    </React.StrictMode>
  );
  return () => root.unmount();
};

const standaloneRoot = document.getElementById('root');
if (standaloneRoot && !window.location.protocol.startsWith('app:')) {
  window.__agyMountReactApp(standaloneRoot);
}
