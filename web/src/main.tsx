import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Gate } from './session';
// Bundled, so the page never fetches a font from the internet.
import '@fontsource/source-sans-3/400.css';
import '@fontsource/source-sans-3/500.css';
import '@fontsource/source-sans-3/600.css';
import '@fontsource/source-sans-3/700.css';
import '@fontsource/zilla-slab/600.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate><App /></Gate>
  </StrictMode>,
);
