import FormsWorkspace from '@/frontend/components/hr/forms/FormsWorkspace';
import { requireCandidateAccess } from '@/app/api/candidates/_lib/auth';

export default async function Page({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ form?: string }> }) {
  const { orgId } = await params;
  const auth = await requireCandidateAccess(orgId, 'candidate_data');
  if (auth.error) return <p role="alert" className="p-6">Forms is available to the HR team in this organization.</p>;
  const { form } = await searchParams;
  return <FormsWorkspace key={orgId} orgId={orgId} formId={form} />;
}
