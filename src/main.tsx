import { StrictMode, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { Moon, Sun } from 'lucide-react';
import '@mantine/core/styles.css';
import App from './App';
import './styles.css';
import './portal.css';
import './theme.css';

function Root() {
  const [colorScheme, setColorScheme] = useState<'dark' | 'light'>(() =>
    window.localStorage.getItem('wayne-theme') === 'light' ? 'light' : 'dark',
  );

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = colorScheme;
    window.localStorage.setItem('wayne-theme', colorScheme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      colorScheme === 'dark' ? '#0d0d12' : '#ffffff',
    );
  }, [colorScheme]);

  const toggleColorScheme = () => {
    const nextScheme = colorScheme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = nextScheme;
    setColorScheme(nextScheme);
  };

  return (
    <MantineProvider
      forceColorScheme={colorScheme}
      theme={{
        primaryColor: colorScheme === 'dark' ? 'violet' : 'teal',
        fontFamily: 'DM Sans, sans-serif',
        headings: { fontFamily: 'Newsreader, Georgia, serif' },
        defaultRadius: 'sm',
      }}
    >
      <App />
      <button
        className="theme-toggle"
        type="button"
        onClick={toggleColorScheme}
        aria-label={colorScheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-pressed={colorScheme === 'dark'}
        title={colorScheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      >
        {colorScheme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        <span>{colorScheme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
      </button>
    </MantineProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);