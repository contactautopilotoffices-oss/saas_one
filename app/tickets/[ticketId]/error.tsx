'use client';

import RouteErrorFallback from '@/frontend/components/ui/RouteErrorFallback';

export default function TicketError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
    return <RouteErrorFallback error={error} reset={reset} area="ticket detail" />;
}
