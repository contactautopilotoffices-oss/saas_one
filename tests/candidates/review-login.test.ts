import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';
import { NextRequest } from 'next/server';
import { reviewReturnPath } from '../../frontend/lib/auth/review-redirect';
import { SCORECARD_SKILLS } from '../../backend/lib/candidates/types';

test('a guest can open and submit only the scorecard in their link without signing in', async () => {
  const raw = 'guest.' + 'a'.repeat(43);
  const fixture = {
    guestScorecardContext: async (_db: unknown, token: string) => token === raw
      ? { cardId: 'card', context: { candidate: 'Candidate', role: 'Engineer', panelName: 'Interviewer',orgId:'org',interviewId:'interview',candidateId:'person',reviewer:{profileId:'guest'},notes:{summary:'The panel discussed shift coverage.',sections:[],decisions:[],actions:['Confirm the start date.']} } } : null,
    getCandidatesAdmin: () => ({}),
    defaultFlowDeps: () => ({}),
    notifySubmittedScorecard: async () => {},
    interviewFeedback: async (_db:unknown,_org:string,_candidate:string,_interview:string,submitted:boolean) => {
      assert.equal(submitted,true);
      return {analysis:{summary:'A strong answer on shift coverage.'}};
    },
    submitScorecard: async (_db: unknown, id: string, _body: unknown, _now: Date, token: string) => {
      assert.equal(id, 'card');
      assert.equal(token, raw);
      return { others: [{ comments: 'Private panel feedback' }] };
    },
  };
  const bundle = await build({
    entryPoints: ['app/api/candidates/scorecards/[token]/route.ts'], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['next/server'],
    plugins: [{ name: 'guest-scorecard', setup(builder) {
      builder.onResolve({filter: /\/(?:candidates\/(?:hiring|access|records|interviewer-directory|interview-feedback)|_lib\/reviewer|emailActions\/tokens)$/},
        () => ({path:'guest-fixture',external:true}));
    } }],
  });
  const mod = {exports:{}};
  const realRequire = createRequire(import.meta.url);
  new Function('module','exports','require',bundle.outputFiles[0].text)(mod,mod.exports,(id: string) => id === 'guest-fixture' ? fixture : realRequire(id));
  const {GET,POST} = mod.exports as typeof import('../../app/api/candidates/scorecards/[token]/route');
  const url = 'https://example.test/api/candidates/scorecards/' + raw;
  const params = { params: Promise.resolve({token:raw}) };
  const page = await GET(new NextRequest(url), params);
  assert.equal(page.status, 200);
  const initial=await page.text();
  assert.match(initial,/The panel discussed shift coverage/);
  assert.match(initial,/Confirm the start date/);
  assert.doesNotMatch(initial,/A strong answer on shift coverage/);
  assert.match(initial, /Anyone with this link can submit this scorecard once/);
  const expired = await GET(new NextRequest(url), {params:Promise.resolve({token:'guest.invalid'})});
  assert.equal(expired.status, 410);
  const notice = await expired.text();
  assert.match(notice, /recruitment-forms\.css[\s\S]*role="alert"[\s\S]*This link is not valid/);
  assert.doesNotMatch(notice, /sessionStorage/);
  const form = new URLSearchParams({overall:'4', recommendation:'proceed'});
  SCORECARD_SKILLS.forEach((_skill, index) => form.set('s' + index, '4'));
  const result = await POST(new NextRequest(url,{method:'POST',body:form}), params);
  assert.equal(result.status, 200);
  const body = await result.text();
  assert.match(body, /Your scorecard is in/);
  assert.match(body,/A strong answer on shift coverage/);
  assert.doesNotMatch(body, /Private panel feedback/);
});

test('internal review links preserve the form through login and require the assigned reviewer', async () => {
  const bundle = await build({
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['next/server'],
    define: { 'process.env.NEXT_PUBLIC_SUPABASE_URL': '"https://auth.example.test"', 'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': '"fixture"' },
    plugins: [{
      name: 'mock-reviewer-session',
      setup(builder) {
        builder.onResolve({ filter: /^@supabase\/ssr$/ }, () => ({path:'middleware',namespace:'review-session'}));
        builder.onResolve({ filter: /\/(supabase\/server|candidates\/(access|requisitions))$/ }, args => ({ path: args.path, namespace: 'review-session' }));
        builder.onLoad({ filter: /.*/, namespace: 'review-session' }, args => ({
          contents: args.path === 'middleware' ? 'export const createServerClient = () => ({auth:{getUser:async()=>({data:{user:{id:"someone-else"}}})}});' : args.path.endsWith('/server')
            ? 'export let user = null; export function setUser(value) { user = value; } export const createClient = async () => ({auth:{getUser: async () => ({data:{user}})}});'
            : args.path.endsWith('/requisitions')
              ? 'export const managementDirector = async () => false; export const rolesOf = async (_,user,org) => { if (org === "unavailable") throw Error("lookup failed"); return org === "property" && user === "reviewer" ? ["staff"] : []; };'
              : 'export const getCandidatesAdmin = () => ({}); export const candidateRoleFacts = async (_,org) => org === "unavailable" ? null : ({ orgRoles: org === "org" ? ["hr"] : [] }); export const canActAtApprovalLevel = () => true;',
        }));
      },
    }],
    stdin: {
      contents: 'export { proxy } from "./proxy"; export { requireAssignedReviewer } from "./app/api/recruitment/_lib/reviewer"; export { setUser } from "@/frontend/utils/supabase/server";',
      resolveDir: process.cwd(),
    },
  });
  const fixture = { exports: {} };
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(fixture, fixture.exports, createRequire(import.meta.url));
  const { requireAssignedReviewer, setUser, proxy } = fixture.exports as {
    proxy: typeof import('../../proxy').proxy;
    requireAssignedReviewer: typeof import('../../app/api/recruitment/_lib/reviewer').requireAssignedReviewer;
    setUser: (value: { id: string } | null) => void;
  };
  const origin = 'https://fms.example.test';
  const assigned = { userId: 'reviewer', organizationId: 'org' };
  for (const path of [
    '/api/candidates/scorecards/scorecard-token',
    '/api/recruitment/candidate-approval/candidate-token',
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
    const existingSession = await proxy(new NextRequest(login));
    assert.equal(existingSession.headers.get('location'), request.url);
    for (const method of ['GET', 'POST']) {
      const switched = await requireAssignedReviewer(new NextRequest(request.url, { method }), assigned);
      assert.equal(switched?.status, 303);
      const destination = new URL(switched!.headers.get('location')!);
      assert.equal(destination.pathname, '/login');
      assert.equal(destination.searchParams.get('mode'), 'switch-account');
      assert.equal(reviewReturnPath(destination.searchParams.get('redirect')), target);
      const signInPage = await proxy(new NextRequest(destination));
      assert.equal(signInPage.headers.get('location'), null, 'the previous session can reach the account-switch login');
    }
    setUser({ id: assigned.userId });
    assert.equal(await requireAssignedReviewer(request, assigned), null);
    assert.equal((await requireAssignedReviewer(request, { ...assigned, organizationId:'inactive' }))?.status, 403);
    assert.equal((await requireAssignedReviewer(request, { ...assigned, organizationId:'unavailable' }))?.status, 503);
  }
  const requisition = new NextRequest(origin + '/api/recruitment/requisitions/act/requisition-token');
  for (const level of ['manager', 'hod']) {
    assert.equal(await requireAssignedReviewer(requisition, { ...assigned, organizationId: 'property' }, level), null);
    assert.equal((await requireAssignedReviewer(requisition, { ...assigned, organizationId: 'inactive' }, level))?.status, 403);
    assert.equal((await requireAssignedReviewer(requisition, { ...assigned, organizationId: 'unavailable' }, level))?.status, 503);
  }
  assert.equal(reviewReturnPath('//somewhere.example.test'), null);
  assert.equal(reviewReturnPath('/api/recruitment/salary-discussion/candidate-token'), null);
  assert.equal(reviewReturnPath('/api/recruitment/offers/act/../candidate-token'), null);
});
