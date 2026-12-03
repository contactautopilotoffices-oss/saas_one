'use client';

import React from 'react';
import { MapPin, Loader2 } from 'lucide-react';

/**
 * Target area field, backed by Google Places autocomplete.
 *
 * Degrades on purpose. Without NEXT_PUBLIC_GOOGLE_MAPS_API_KEY, or if the
 * script fails to load, this is an ordinary text box and the user types the
 * area as before: the field is free text in the database either way, so a
 * missing key must never block queuing a campaign.
 *
 * Biased to India and restricted to places rather than businesses, because the
 * field means "which part of town", not "which office".
 */

declare global {
    interface Window {
        google?: {
            maps?: {
                places?: {
                    Autocomplete: new (
                        input: HTMLInputElement,
                        opts?: Record<string, unknown>
                    ) => { addListener: (e: string, cb: () => void) => void; getPlace: () => { name?: string; formatted_address?: string } };
                };
            };
        };
        __abmMapsLoading__?: Promise<void>;
    }
}

const SCRIPT_ID = 'google-maps-places';

/** Load the Places library once per page, however many inputs ask for it. */
function loadMaps(apiKey: string): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    if (window.google?.maps?.places) return Promise.resolve();
    if (window.__abmMapsLoading__) return window.__abmMapsLoading__;

    window.__abmMapsLoading__ = new Promise<void>((resolve, reject) => {
        const existing = document.getElementById(SCRIPT_ID);
        if (existing) {
            existing.addEventListener('load', () => resolve());
            existing.addEventListener('error', () => reject(new Error('script error')));
            return;
        }
        const s = document.createElement('script');
        s.id = SCRIPT_ID;
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places`;
        s.async = true;
        s.defer = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('Google Maps failed to load'));
        document.head.appendChild(s);
    });
    return window.__abmMapsLoading__;
}

export default function PlaceAutocompleteInput({
    id,
    value,
    onChange,
    placeholder,
    className,
}: {
    id: string;
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    className?: string;
}) {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || '';
    const ref = React.useRef<HTMLInputElement | null>(null);
    const [state, setState] = React.useState<'off' | 'loading' | 'ready' | 'failed'>(
        apiKey ? 'loading' : 'off'
    );

    React.useEffect(() => {
        if (!apiKey) return;
        let cancelled = false;

        loadMaps(apiKey)
            .then(() => {
                if (cancelled || !ref.current) return;
                const places = window.google?.maps?.places;
                if (!places) { setState('failed'); return; }

                const ac = new places.Autocomplete(ref.current, {
                    types: ['geocode'],
                    componentRestrictions: { country: 'in' },
                    fields: ['name', 'formatted_address'],
                });
                ac.addListener('place_changed', () => {
                    const place = ac.getPlace();
                    // Prefer the short locality name: "Andheri East" reads
                    // better in a table than the full postal address.
                    const picked = place?.name || place?.formatted_address || '';
                    if (picked) onChange(picked);
                });
                setState('ready');
            })
            .catch(() => { if (!cancelled) setState('failed'); });

        return () => { cancelled = true; };
        // onChange is intentionally not a dependency: re-registering the
        // listener on every keystroke would stack handlers on the input.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [apiKey]);

    return (
        <div className="relative">
            <MapPin className="w-4 h-4 text-text-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
                id={id}
                ref={ref}
                type="text"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                autoComplete="off"
                className={className ?? 'w-full pl-9 pr-9 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30'}
            />
            {state === 'loading' && (
                <Loader2 className="w-3.5 h-3.5 text-text-secondary absolute right-3 top-1/2 -translate-y-1/2 animate-spin" />
            )}
            {state === 'off' && (
                <p className="text-xs text-text-secondary mt-1">
                    Type the area. Map suggestions need{' '}
                    <span className="font-mono">NEXT_PUBLIC_GOOGLE_MAPS_API_KEY</span>.
                </p>
            )}
            {state === 'failed' && (
                <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                    Map suggestions could not load, so this is plain text. Check the Maps key and that Places API is
                    enabled for it.
                </p>
            )}
        </div>
    );
}
