export function onboardingCasesHref(target: { case?: string; legacy?: string } = {}) {
  const query = new URLSearchParams({ view: 'onboarding', onboarding: 'cases' });
  if (target.case) query.set('case', target.case);
  if (target.legacy) query.set('legacy', target.legacy);
  return `?${query}`;
}
