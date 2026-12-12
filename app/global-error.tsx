'use client';

import './globals.css';
import RouteErrorFallback from '@/frontend/components/ui/RouteErrorFallback';

// Catches crashes in the root layout itself (providers, notification system). It replaces the root layout,
// so it renders its own <html> and <body>.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
    return (
        <html lang="en">
            <body>
                <RouteErrorFallback error={error} reset={reset} area="root layout" />
            </body>
        </html>
    );
}
