import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import App from './App';
import './styles.css';
import './portal.css';
import '@mantine/core/styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider
      theme={{
        primaryColor: 'teal',
        fontFamily: 'DM Sans, sans-serif',
        headings: { fontFamily: 'Newsreader, Georgia, serif' },
        defaultRadius: 'sm',
      }}
    >
      <App />
    </MantineProvider>
  </StrictMode>,
);