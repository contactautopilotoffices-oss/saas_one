# 05 — Server and client component boundaries

[← 04 State](04_STATE_MANAGEMENT_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [06 Data fetching →](06_DATA_FETCHING_AUDIT.md)

## 1. Current shape (VERIFIED)

| Item | Count |
|---|---:|
| Route pages (`page.tsx`) | 126 |
| … with `'use client'` | **86** |
| … server pages | 40, almost all 2–60-line wrappers that render one client component with no data |
| Server pages that read cookies/headers or use the server Supabase client | **6** (`oauth/consent`, `snags/intake`, `hr-assistant/documents`, `ai-assistant`, `ai-assistant/train`, `scan/[generatorId]`) |
| Layouts | 11 (5 client: `(dashboard)/layout.tsx`, `org/[orgId]/layout.tsx`, `property/[propertyId]/layout.tsx`, `crm/layout.tsx`, `app/template.tsx`) |
| `error.tsx` / `global-error.tsx` | **0 / 0** |
| `loading.tsx` | **0** |
| React error boundaries (class components) | **1**: `frontend/components/agents/TabBoundary.tsx`, used only in the agents area |

**Reading:** the App Router is used as a **router only**. Rendering and data loading happen in the browser.
Example: `app/(dashboard)/[orgId]/dashboard/page.tsx` is a server component of 6 lines that returns
`<UnifiedDashboard />`, a client component that then loads the session in an effect, picks a role dashboard
and fetches everything.

## 2. Findings

### 2.1 No error boundaries: one render crash blanks the whole page (VERIFIED, HIGH)

There are no `error.tsx` files at any route level, no `global-error.tsx`, and only one class error boundary,
used in the agents area. Any render-time exception, such as the hook-order class of bug in
[03 §1](03_REACT_HOOKS_AUDIT.md#1-rules-of-hooks-violations-verified-fixed-on-this-branch-only) or a `null` field
read inside a 3,000-line dashboard, makes React unmount the **whole tree up to the nearest boundary**. Here that's
the root, so the user sees Next.js's default error screen and loses everything on the page, not just the broken widget.

**Direction:** add `error.tsx` at `app/(dashboard)/`, `app/property/[propertyId]/` and `app/tickets/`, plus
a `global-error.tsx`. These are new files with no change to existing behaviour. Wrap dashboard tabs in a
`TabBoundary`-style boundary. **Regression risk:** very low. **Test:** render a component that throws and assert
the fallback appears.

### 2.2 Auth gating happens on the client (VERIFIED code; security impact UNKNOWN)

`app/(dashboard)/layout.tsx` (client) waits for `useAuth()` and then `router.push('/login')` in an effect
(lines 53–56). The ticket page does its own `supabase.auth.getUser()` check (line 355). `proxy.ts` refreshes the
Supabase session on the server for every request (lines 78–90), but this audit didn't establish whether it
**blocks** unauthenticated access to every route. Data protection ultimately relies on API route checks and
RLS. Rules forbid changing auth here; this is flagged for the security audit.

### 2.3 Thin client pages that could be server components (POTENTIAL, LOW risk to change)

32 client pages are under 40 lines, e.g. `app/(dashboard)/[orgId]/ai-tickets/page.tsx` (9 lines),
`org-efficiency/page.tsx` (9), `meetings/[meetingId]/page.tsx` (10). Usually the only reason for
`'use client'` is `useParams()`.

| | |
|---|---|
| Current behaviour | Page is client only so it can read params |
| Necessary? | No. A server page receives `params` as a prop and can pass them down |
| What could break | Nothing visible, as long as the child is already a client component |
| Benefit | Small (one fewer client module per route). **Don't do this for its own sake**; do it when touching the route |

### 2.4 Big data screens fetch after hydration (VERIFIED pattern, INFERENCE on cost)

Dashboard → `UnifiedDashboard` → session effect → role dashboard chunk (lazy) → each widget's own fetch.
That's at least 3 sequential network steps before data shows (INFERENCE from code order; real timings
UNKNOWN). Moving the *first* screen's data to a server component (pass initial data as props) would remove
one or two steps. **What prevents it today:** session and role are resolved client-side (§2.2 and
[04 §3.1](04_STATE_MANAGEMENT_AUDIT.md#31-two-sources-of-truth-for-who-am-i-and-what-is-my-role-verified-medium)),
and widgets own their fetching. This is a larger change; do it after the data-hook work in [06](06_DATA_FETCHING_AUDIT.md).

### 2.5 Root `template.tsx` wraps every route (VERIFIED, INFO)

`app/template.tsx` is a client component that renders `PageTransition` (framer-motion) around every page.
Templates **remount on every navigation by design**, so the animation re-runs and any state inside the
template is reset. Fine if intended. It also means framer-motion is in the shared bundle for every route.

### 2.6 Hydration risks (POTENTIAL)

Client components are server-rendered first, then hydrated. Initial state that differs between server and
browser causes hydration warnings or visible flicker:

| File:line | Code | Risk |
|---|---|---|
| `frontend/components/meetings/MeetingRoom.tsx:275` | `useState(() => typeof window !== 'undefined' && window.matchMedia(...).matches)` | Server renders `false`, a desktop browser `true` → mismatch |
| `frontend/components/candidates/ResumesView.tsx:833` | `useState(() => JSON.parse(localStorage.getItem(...)))` | Server throws (caught) → `[]`; browser → saved list → mismatch if it affects markup |
| `frontend/components/ops/TicketFlowMap.tsx:122` | `useState(new Date().toISOString().split('T')[0])` | Server (UTC) vs browser (IST) can differ by date between 00:00 and 05:30 IST |

`<html suppressHydrationWarning>` in `app/layout.tsx` hides mismatches on the `<html>` element only, not inside.

### 2.7 Sensitive data on the client (VERIFIED: none found via env)

No client component reads a non-`NEXT_PUBLIC_` env var. The service-role admin client is never imported by
a `'use client'` file. Browser queries use the anon key and rely on RLS. The hard-coded email role override
in [04 §3.1](04_STATE_MANAGEMENT_AUDIT.md#31-two-sources-of-truth-for-who-am-i-and-what-is-my-role-verified-medium)
ships to every browser. That's a privacy and maintainability issue (it reveals an individual's email in the JS bundle).

## 3. Components that could become server components

| Component / route | Why client now | Blocker |
|---|---|---|
| 32 thin pages (§2.3) | `useParams` | None |
| `app/privacy`, `terms`, `privacy-policy`, `data-deletion` | Check individually: `privacy` is already server | Low |
| Landing (`app/landing`) | Animations (gsap / framer-motion) | Keep the animated parts as client islands |
| Dashboards, ticket page | Heavy interactivity, realtime, client-side session | Not a candidate until data loading is moved out |
