import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/familjen-grotesk/index.css';
import { Board } from './board.js';
import { How } from './how.js';
import './style.css';

export function go(path: string): void {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);
  const id = /^\/b\/([a-z0-9]{12})\/?$/.exec(path)?.[1];
  if (path === '/how') return <How />;
  return <Board key={id ?? 'home'} id={id} />;
}

// Canvas text does not wait for web fonts, so load the font before the first paint.
void document.fonts.load("600 18px 'Familjen Grotesk Variable'").finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
