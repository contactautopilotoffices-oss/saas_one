import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { NextRequest } from 'next/server';
import { reviewReturnPath } from '../../frontend/lib/auth/review-redirect';

test('internal review links preserve the form through login and require the assigned reviewer', async () => {
  const bundle = await build({
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['next/server'],
    plugins: [{
      name: 'mock-reviewer-session',
      setup(builder) {
        builder.onResolve({ filter: /\/(supabase\/server|candidates\/access)$/ }, args => ({ path: args.path, namespace: 'review-session' }));
        builder.onLoad({ filter: /.*/, namespace: 'review-session' }, args => ({
          contents: args.path.endsWith('/server')
            ? 'export let user = null; export function setUser(value) { user = value; } export const createClient = async () => ({auth:{getUser: async () => ({data:{user}})}});'
            : 'export const candidateRoleFacts = async () => ({ orgRoles: ["hr"] }); export const canActAtApprovalLevel = () => true;',
        }));
      },
    }],
    stdin: {
      contents: 'export { requireAssignedReviewer } from "./app/api/recruitment/_lib/reviewer"; export { setUser } from "@/frontend/utils/supabase/server";',
      resolveDir: process.cwd(),
    },
  });
  const fixture = { exports: {} };
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(fixture, fixture.exports, createRequire(import.meta.url));
  const { requireAssignedReviewer, setUser } = fixture.exports as {
    requireAssignedReviewer: typeof import('../../app/api/recruitment/_lib/reviewer').requireAssignedReviewer;
    setUser: (value: { id: string } | null) => void;
  };
  const origin = 'https://fms.example.test';
  const assigned = { userId: 'reviewer', organizationId: 'org' };
  for (const path of [
    '/api/candidates/scorecards/scorecard-token',
    '/api/recruitment/candidate-approval/test-candidate-token',
    '/api/recruitment/requisitions/act/requisition-token',
    '/api/recruitment/offers/act/offer-token',
  ]) {
    const target = `${path}?from=email`;
    const request = new NextRequest(`${origin}${target}`);
    setUser(null);
    const redirect = await requireAssignedReviewer(request, assigned);
    assert.equal(redirect?.status, 303);
    const login = new URL(redirect!.headers.get('location')!);
    assert.equal(login.origin, origin);
    assert.equal(login.pathname, '/login');
    assert.equal(reviewReturnPath(login.searchParams.get('redirect')), target);
    setUser({ id: 'someone-else' });
    assert.equal((await requireAssignedReviewer(request, assigned))?.status, 403);
    setUser({ id: assigned.userId });
    assert.equal(await requireAssignedReviewer(request, assigned), null);
  }
  assert.equal(reviewReturnPath('//somewhere.example.test'), null);
  assert.equal(reviewReturnPath('/api/recruitment/salary-discussion/candidate-token'), null);
  assert.equal(reviewReturnPath('/api/recruitment/offers/act/../candidate-token'), null);
});
