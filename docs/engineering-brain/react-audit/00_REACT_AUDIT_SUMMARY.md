# React architecture and code-quality audit: summary

**Audit date:** 12 December 2026
**Scope:** web application only (`app/`, `frontend/`, plus the shared `lib/` / `backend/` code that components
import). The React Native mobile repository is **out of scope** and wasn't inspected.
**Type:** read-only, evidence-based audit. No application source, configuration, dependency, schema or style was changed
for this audit; only the documents in this folder were added.

**Repository context**
* Branch: `claude/react-architecture-audit-1797062854`
* Based on commit `b7dc814b`, which is `main` (`46e56579`) plus two earlier commits from the previous session: the
  structural audit report and a Rules-of-Hooks fix. Where that fix matters, documents say so.
* Working tree clean apart from this folder.

## Fix status on this branch (follow-up, 12 Dec 2026)

After the read-only audit, these findings were fixed on the same branch at the owner's request. The documents
below still describe the code **as audited**.

| Finding | Status | Change |
|---|---|---|
| R-01 ticket link / refresh redirects home | **Fixed** | `TicketDetailPage` resolves a ticket number to its id (`resolveTicketIdByNumber`) and passes the id to `TicketDetailContent` as a prop. A reload in the same tab uses the id remembered when the URL was rewritten. Otherwise the lookup accepts only a **single** match, because `tickets.ticket_number` is not unique; it also checks `legacy_ticket_number`. Ambiguous or unknown numbers go home, signed-out users go to `/login`, and words without digits (e.g. `/tickets/requests`) still go home |
| R-02 no error boundaries | **Fixed** | `app/global-error.tsx` plus `error.tsx` in `(dashboard)`, `org/[orgId]`, `property/[propertyId]`, `tickets/[ticketId]`, sharing `ui/RouteErrorFallback.tsx`; crashes reported through new `reportUiError` in `lib/errorTracking.tsx` |
| R-03 stale filters after "ticket created" | **Fixed** | `TicketsView` listener calls the latest fetchers through `latestFetchersRef` |
| R-05 cache context re-renders all consumers | **Fixed** | `DataCacheContext` keeps the cache in a ref; `getCachedData` no longer changes identity; context value memoized |
| R-06 stock: two delete paths | **Fixed (stock)** | Single delete in `StockItemList` uses the same API route as bulk delete |
| R-10 floor filter not in the URL | **Fixed** | `floorFilter` added to the URL-sync effect dependencies |
| R-11 Rules-of-Hooks violations | **Fixed** (commit `b7dc814b`) | — |
| R-15 dead code | **Partly fixed** | Removed unused `tickets/TicketDetail.tsx`, `components/deprecated/*` (4), `procurement/payment-urgency/*` (6), about 4,300 lines. Demo routes and `GlobalContext` mock kept (URL / behaviour change; needs owner decision) |
| R-04, R-07, R-08, R-09, R-12–R-14, R-16 | Open | R-07 changes auth (owner decision); R-04 needs Supabase type generation with project access; R-08 needs tests first (R-09) |

## Documents

| # | Document | What it answers |
|---|---|---|
| 01 | [Component inventory](01_COMPONENT_INVENTORY.md) | How many components, how big, client vs server, duplicates |
| 02 | [Component architecture](02_COMPONENT_ARCHITECTURE.md) | Separation of concerns in the largest components |
| 03 | [React hooks](03_REACT_HOOKS_AUDIT.md) | Rules of Hooks, stale closures, dependencies, effects, cleanup |
| 04 | [State management](04_STATE_MANAGEMENT_AUDIT.md) | Who owns which state; contexts; caches |
| 05 | [Server/client boundaries](05_SERVER_CLIENT_BOUNDARY_AUDIT.md) | `'use client'`, error boundaries, hydration, auth gating |
| 06 | [Data fetching](06_DATA_FETCHING_AUDIT.md) | Traced flows; duplicate fetches; two data paths |
| 07 | [Rendering performance](07_RENDERING_PERFORMANCE_AUDIT.md) | Verified problems vs risks vs hypotheses |
| 08 | [TypeScript contracts](08_REACT_TYPESCRIPT_AUDIT.md) | `any`, duplicated domain types, DB types |
| 09 | [Testability](09_COMPONENT_TESTABILITY_AUDIT.md) | What is tested, critical gaps, coupling |
| 10 | [Module review](10_MODULE_REACT_AUDIT.md) | Ticketing, PPM, procurement, stock, utilities, VMS… |
| 11 | [Findings and priorities](11_REACT_FINDINGS_AND_PRIORITIES.md) | R-01…R-17 with severity, evidence, tests |

Related earlier documents (not modified): `docs/STRUCTURAL_AUDIT_2026-12.md`, `docs/CODEBASE_AUDIT.md`,
`docs/DASHBOARD_PERFORMANCE_AUDIT.md`, `docs/COMPONENT_CONTRACT.md`.

## Tools and methods

* `git status` / `git log` for context; a read-only Node script over all 899 TSX/JSX files (lines, `'use client'`, hook
  and fetch counts); `grep` / `ripgrep` for patterns; manual reading of every file cited with a line number.
* `npx eslint .` (11 Dec 2026): 4,994 errors / 4,035 warnings repo-wide; `tsc --noEmit`; `next build` (passes).
* Every heuristic hit was re-checked by hand. Several were **false positives and were dropped** (e.g. "missing"
  listener cleanups that were on one line; `useMemo` dependency warnings on constants).
* **Not done:** browser profiling, bundle analysis, database or RLS inspection, production data. No performance
  figures appear in these documents.

## Actual React architecture, in brief

The App Router is used as a **router**; almost everything renders and fetches in the browser. 831 of 899 TSX files
are explicit client components; 86 of 126 pages are client; there are **no `error.tsx` or `loading.tsx` files**.
Each feature is a large client component that holds its own state in many `useState` calls (6,227 in total;
`useReducer` is used once), loads its own data with `useEffect` + `fetch('/api…')` (988 sites) **or** direct browser
Supabase queries (282 in 82 files), and renders its own UI. There's no data library; three homemade cache
layers exist (`DataCacheContext`, `useWidgetData`, per-component module caches). Role dashboards are lazy-loaded
well, but are internally copy-pasted. The recruitment module is the exception and a good internal model.

## Top 10 verified findings

1. **R-01 (HIGH):** reloading or sharing a ticket link sends users to the home page (URL rewritten to the ticket number; guard accepts only UUIDs).
2. **R-02 (HIGH):** no error boundaries anywhere outside the agents area; any render error blanks the whole page.
3. **R-03 (HIGH):** ticket list reloads with stale filters after a ticket is created (stale closure).
4. **R-04 (HIGH):** no typed DB layer (`Database = any`, unused); 14 conflicting `Ticket` definitions with different status sets.
5. **R-05 (MEDIUM):** `DataCacheContext` re-renders all 31 consumers on every write and re-subscribes the diesel realtime channel.
6. **R-06 (MEDIUM):** two write paths per table (stock: browser delete vs API bulk delete), so business rules are duplicated in API and DB trigger.
7. **R-07 (MEDIUM):** two session/role sources (`AuthContext` vs `useAppSession`) and a hard-coded personal email granting master-admin in client code.
8. **R-08 (MEDIUM):** 5,015-line ticket page with 61 `useState` in one component; 3 admin dashboards sharing 180–280 copy-pasted lines.
9. **R-09 (MEDIUM):** no UI tests for ticketing, PPM, stock or utilities; CI runs only 2 requisition tests.
10. **R-10 (MEDIUM):** 206 missing-dependency warnings; one confirmed bug (floor filter never written to the URL).

## Top 10 potential improvements

1. Add `error.tsx` / `global-error.tsx` and tab-level boundaries (additive, very low risk).
2. Fix R-01 and R-03 with tests that reproduce them.
3. Memoize the cache context value; read the cache through a ref.
4. Generate Supabase types; single `Ticket` / `TicketStatus` source.
5. CI on every PR: type-check, lint (ignore `public/`), existing test suites; block on `rules-of-hooks`.
6. Characterization tests for the ticket page per role and per status action.
7. One write path per table, starting with stock.
8. Shared read hooks (`useProperties`, `useMemberships`) on the existing `useWidgetData` cache (~70 duplicate fetch sites).
9. Lazy-load `xlsx` / `exceljs` / `jspdf` on click.
10. Then split the ticket page and dashboards panel by panel, behind tests.

## Major unknowns

* Real render and load timings (needs React Profiler and Lighthouse on staging).
* Whether `proxy.ts` blocks unauthenticated access to every route; RLS policies for browser-queried tables.
* Whether DB trigger `stock_list_guards` is deployed in production.
* Whether the hard-coded email role override has any effect beyond the UI.
* Bundle composition (needs a bundle analyzer; installing one was out of scope).

## Recommended implementation order

1. **Safety net:** CI workflow + error boundaries + merge `b7dc814b`. No behaviour change.
2. **Correctness:** R-01, R-03, R-10 floor filter, each with a test that fails first.
3. **Contracts:** generated DB types, a unified ticket type, cache-context memoization.
4. **Tests:** ticket page characterization suite.
5. **Data paths:** stock single write path; shared read hooks.
6. **Owner decision:** session/role unification and removal of the email override (auth change).
7. **Structure:** split the ticket page, then de-duplicate admin dashboards, one panel per PR.

## Reproducing the numbers

```bash
# TSX inventory (lines, 'use client', hooks, fetch, supabase) — script kept outside the repo
node inventory.mjs . rows.json
npx eslint .                      # lint totals by rule
node --max-old-space-size=8192 node_modules/.bin/tsc --noEmit -p .
grep -rlE "\.from\(['\"][a-z_]+['\"]\)" app frontend --include=*.tsx | wc -l   # browser query files
find app -name error.tsx | wc -l                                               # error boundaries
```
