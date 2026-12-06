import OnboardingWorkspace from '@/frontend/components/candidates/OnboardingWorkspace';
export default async function Page(
  { params, searchParams }: {
    params: Promise<{ orgId: string }>;
    searchParams: Promise<{ case?: string; legacy?: string }>;
  },
) {
  const [{ orgId }, query] = await Promise.all([params, searchParams]);
  return <OnboardingWorkspace org={orgId} initialId={query.case} legacyId={query.legacy} />;
}
