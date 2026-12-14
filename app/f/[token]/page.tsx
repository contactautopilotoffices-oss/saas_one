import { PublicFormPage } from '@/frontend/components/hr/forms/RespondentForm';

export const metadata = { title: 'HR form | Autopilot', robots: { index: false, follow: false } };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PublicFormPage key={token} token={token} />;
}
