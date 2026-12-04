import ExitManagement from '@/frontend/components/hr/ExitManagement';

export default async function ExitManagementPage({ params, searchParams }: {
    params: Promise<{ orgId: string }>;
    searchParams: Promise<{ tab?: string; case?: string }>;
}) {
    const [{ orgId }, query] = await Promise.all([params, searchParams]);
    return <ExitManagement key={`${orgId}:${query.tab ?? ''}:${query.case ?? ''}`} orgId={orgId} initialTab={query.tab} initialCase={query.case} />;
}
