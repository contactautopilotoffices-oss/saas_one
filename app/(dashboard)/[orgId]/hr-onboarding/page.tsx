import { redirect } from 'next/navigation';
import { onboardingCasesHref } from '@/frontend/components/candidates/onboarding-href';
export default async function Page(
  { params, searchParams }: {
    params: Promise<{ orgId: string }>;
    searchParams: Promise<{ case?: string; legacy?: string }>;
  },
) {
  const [{ orgId }, query] = await Promise.all([params, searchParams]);
  redirect(`/${encodeURIComponent(orgId)}/recruitment${onboardingCasesHref(query)}`);
}
