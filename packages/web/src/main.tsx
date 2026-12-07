import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { installReloadAfterUpdate } from './app/reload-after-update';
import '@marie/shared-ui/tokens.css';
import './styles/base.css';

installReloadAfterUpdate();

const root = document.getElementById('root');
if (root === null) throw new Error('index.html has no #root.');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
