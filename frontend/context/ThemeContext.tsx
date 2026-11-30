'use client';

import { usePathname } from 'next/navigation';
import React, { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';

interface ThemeContextType {
    theme: Theme;
    toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);
const APP_THEME = 'theme';
const RECRUITMENT_THEME = 'recruitment-theme';
type ThemeKey = typeof APP_THEME | typeof RECRUITMENT_THEME;
const inMemoryTheme: Partial<Record<ThemeKey, Theme>> = {};
const listeners = new Set<() => void>();

function readTheme(key: ThemeKey): Theme {
    if (inMemoryTheme[key]) return inMemoryTheme[key];
    try { return localStorage.getItem(key) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    window.addEventListener('storage', listener);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', listener);
    };
}

const defaultTheme = (): Theme => 'light';

export function ThemeProvider({ children }: { children: React.ReactNode }) {
    const pathname = usePathname() ?? '';
    const key = /\/recruitment\/?$/.test(pathname) ? RECRUITMENT_THEME : APP_THEME;
    const lightOnly = /\/(?:hr-tickets|hr-assistant\/documents|hiring-requests)\/?$/.test(pathname);
    const theme = useSyncExternalStore(subscribe, () => lightOnly ? 'light' : readTheme(key), defaultTheme);

    // Apply before paint so the document and its dialogs switch together on navigation.
    useLayoutEffect(() => {
        document.documentElement.classList.toggle('dark', theme === 'dark');
    }, [theme]);

    const toggleTheme = () => {
        if (lightOnly) return;
        const newTheme = theme === 'light' ? 'dark' : 'light';
        try {
            localStorage.setItem(key, newTheme);
            delete inMemoryTheme[key];
        } catch {
            inMemoryTheme[key] = newTheme;
        }
        listeners.forEach(listener => listener());
    };

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme }}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const context = useContext(ThemeContext);
    if (context === undefined) {
        throw new Error('useTheme must be used within a ThemeProvider');
    }
    return context;
}
