import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Gate } from './session';
// Bundled, so the page never fetches a font from the internet.
import '@fontsource/alegreya-sans/400.css';
import '@fontsource/alegreya-sans/500.css';
import '@fontsource/alegreya-sans/700.css';
import '@fontsource/alegreya-sans/800.css';
import '@fontsource/eczar/600.css';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Gate><App /></Gate>
  </StrictMode>,
);
