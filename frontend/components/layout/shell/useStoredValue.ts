'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * A string remembered in this browser (localStorage) that every component reading the same key sees change at once.
 * Used by the unified app shell for the collapsed rail and the folded module groups. The server render and the first
 * client render read `fallback`, so hydration always matches.
 */
const watchers = new Map<string, Set<() => void>>();

function read(key: string, fallback: string): string {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

export function useStoredValue(key: string, fallback: string): [string, (next: string) => void] {
    const subscribe = useCallback((notify: () => void) => {
        let set = watchers.get(key);
        if (!set) { set = new Set(); watchers.set(key, set); }
        set.add(notify);
        return () => { set!.delete(notify); };
    }, [key]);
    const value = useSyncExternalStore(subscribe, () => read(key, fallback), () => fallback);
    const write = useCallback((next: string) => {
        try { localStorage.setItem(key, next); } catch { /* remembered for this visit only */ }
        watchers.get(key)?.forEach(notify => notify());
    }, [key]);
    return [value, write];
}
