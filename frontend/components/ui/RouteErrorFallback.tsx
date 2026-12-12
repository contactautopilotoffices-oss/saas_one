'use client';

import { useEffect } from 'react';
import { AlertCircle } from 'lucide-react';
import { reportUiError } from '@/frontend/lib/errorTracking';

interface RouteErrorFallbackProps {
    error: Error & { digest?: string };
    reset: () => void;
    /** Where the crash happened, for the error report (e.g. "dashboard", "ticket detail"). */
    area: string;
}

/**
 * Shared screen for route-level error.tsx files. Without these, one crashing widget unmounted the
 * whole page to Next.js's default error screen.
 */
export default function RouteErrorFallback({ error, reset, area }: RouteErrorFallbackProps) {
    useEffect(() => {
        reportUiError(error, `route:${area}`);
    }, [error, area]);

    return (
        <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="w-14 h-14 rounded-full bg-red-100 flex items-center justify-center">
                <AlertCircle className="w-7 h-7 text-red-500" />
            </div>
            <div>
                <p className="font-bold text-slate-800 mb-1">Something went wrong on this page</p>
                <p className="text-sm text-slate-500 max-w-sm">
                    The error has been reported. You can try again, or reload the page.
                </p>
            </div>
            <div className="flex gap-3">
                <button
                    onClick={reset}
                    className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold hover:bg-slate-800"
                >
                    Try again
                </button>
                <button
                    onClick={() => window.location.reload()}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50"
                >
                    Reload page
                </button>
            </div>
        </div>
    );
}
