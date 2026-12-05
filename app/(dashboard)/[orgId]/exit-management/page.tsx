import { redirect } from 'next/navigation';

export default async function ExitManagementPage({ params, searchParams }: {
    params: Promise<{ orgId: string }>;
    searchParams: Promise<{ tab?: string; case?: string }>;
}) {
    const [{ orgId }, query] = await Promise.all([params, searchParams]);
    const next = new URLSearchParams({ view: 'exit-management' });
    if (query.tab) next.set('exitTab', query.tab);
    if (query.case) next.set('exitCase', query.case);
    redirect(`/${encodeURIComponent(orgId)}/recruitment?${next}`);
}
