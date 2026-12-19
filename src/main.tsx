import { createRoot } from 'react-dom/client';
import { App } from './App';
import './ui/styles.css';
import './ui/overhaul.css';

// StrictMode is deliberately not used: its double-mounting would create two
// GPU renderers on the same canvas.
createRoot(document.getElementById('root')!).render(<App />);
