import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Gate } from './session';
// Bundled, so the page never fetches a font from the internet.
import '@fontsource/asap/400.css';
import '@fontsource/asap/500.css';
import '@fontsource/asap/600.css';
import '@fontsource/asap/700.css';
import '@fontsource/podkova/600.css';
import '@fontsource/sometype-mono/400.css';
import '@fontsource/sometype-mono/700.css';
import './styles.css';
import './timeline.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate><App /></Gate>
  </StrictMode>,
);
