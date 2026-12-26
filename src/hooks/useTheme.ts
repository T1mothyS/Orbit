import { useLayoutEffect, useSyncExternalStore, type SetStateAction } from 'react';

type Theme = 'light' | 'dark';

const STORAGE_KEY = 'theme';
const subscribers = new Set<() => void>();
let temporaryChoice: Theme | undefined;
let media: MediaQueryList | undefined;

function systemTheme() {
  return media ??= window.matchMedia('(prefers-color-scheme: dark)');
}

function currentTheme(): Theme {
  if (temporaryChoice) return temporaryChoice;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // A browser can deny storage independently of the system preference.
  }
  return systemTheme().matches ? 'dark' : 'light';
}

function refresh() {
  subscribers.forEach(update => update());
}

function storageChanged(event: StorageEvent) {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  try {
    if (event.storageArea !== window.localStorage) return;
  } catch {
    return;
  }
  temporaryChoice = undefined;
  refresh();
}

function subscribe(update: () => void) {
  if (!subscribers.size) {
    systemTheme().addEventListener('change', refresh);
    window.addEventListener('storage', storageChanged);
  }
  subscribers.add(update);
  return () => {
    subscribers.delete(update);
    if (!subscribers.size) {
      systemTheme().removeEventListener('change', refresh);
      window.removeEventListener('storage', storageChanged);
    }
  };
}

function setTheme(next: SetStateAction<Theme>) {
  const choice = typeof next === 'function' ? next(currentTheme()) : next;
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
    temporaryChoice = window.localStorage.getItem(STORAGE_KEY) === choice ? undefined : choice;
  } catch {
    temporaryChoice = choice;
  }
  // A storage event only fires in other documents.
  refresh();
}

const toggleTheme = () => setTheme(theme => theme === 'light' ? 'dark' : 'light');

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, currentTheme, () => 'light' as const);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);
  return { theme, setTheme, toggleTheme };
}
