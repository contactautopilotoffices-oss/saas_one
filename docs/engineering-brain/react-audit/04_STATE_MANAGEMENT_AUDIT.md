# 04 — State management audit

[← 03 Hooks](03_REACT_HOOKS_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [05 Server/client →](05_SERVER_CLIENT_BOUNDARY_AUDIT.md)

## 1. Patterns found (VERIFIED)

| Pattern | Where / how much |
|---|---|
| Component `useState` | 6,227 calls in 663 files. **The dominant pattern** |
| React Context | 5 app-wide providers in `frontend/context/` (Auth, DataCache, Global, Sound, Theme), all mounted in `app/layout.tsx`, plus ~10 feature-level providers |
| `useReducer` | 1 call in the whole app |
| URL / search params | `useSearchParams` in 49 files (e.g. `TicketsView` keeps its filters in the URL) |
| `localStorage` | 116 calls in 39 files · `sessionStorage` 106 calls in 19 files |
| Module-level caches outside React | `frontend/lib/dashboard/useWidgetData.ts` (Map + in-flight dedupe + localStorage, used by 25 files); also caches in `ConsoleTasks.tsx` and `UserDirectory.tsx`, registered through `frontend/lib/dashboard/sessionCaches.ts` |
| External state libraries | **None** (no Redux, Zustand, React Query, SWR, Jotai) |
| Server-provided state (RSC props) | Rare. Most server pages render a client component with no data props ([05](05_SERVER_CLIENT_BOUNDARY_AUDIT.md)) |

## 2. Important state: owner → consumers

| State | Owner (source of truth) | Consumers | Notes |
|---|---|---|---|
| Logged-in user, session, membership | `AuthContext` (`frontend/context/AuthContext.tsx:61–65`) | 96 files via `useAuth()` | Value memoized (`useMemo`, line 464). Membership cached 5 min |
| **Also** session + role | `useAppSession` (`frontend/hooks/useAppSession.ts`) | 5 files incl. `UnifiedDashboard` | **Duplicate source of truth** (§3.1) |
| Client data cache | `DataCacheContext` | 31 files via `useDataCache()` | Value **not** memoized; every write re-renders all consumers ([03 §4](03_REACT_HOOKS_AUDIT.md#4-cache-context-drives-effects-in-other-components-verified-medium)) |
| Widget data cache | Module Map in `useWidgetData.ts` | 25 files | Second cache layer with its own TTL (60 s) and its own invalidation |
| Org / property / building "context" | `GlobalContext` (default = `MOCK_ORG`) | 1 file (`ContextBar.tsx`) | Mock-seeded ([02 §5](02_COMPONENT_ARCHITECTURE.md#5-global-context-seeded-with-mock-data-verified)) |
| Selected property in dashboards | Each dashboard's own `useState` (e.g. `OrgAdminDashboard`) + `saas_org_id` cookie set in `proxy.ts` | The dashboard and its tabs, via props | Not shared across dashboards |
| Ticket list filters | `TicketsView` `useState` **and** URL search params | Same component | Kept in sync by hand in one effect → bug [03 §3](03_REACT_HOOKS_AUDIT.md#3-missing-dependency-floor-filter-not-written-to-the-url-verified-medium) |
| Ticket detail (ticket, comments, activities, materials, roles…) | 61 `useState` in `TicketDetailContent` | Same component only | Refreshed by realtime plus a manual `fetchTicketDetails` after every action |
| Theme | `ThemeContext` | 13 files | Value object recreated each render (`ThemeContext.tsx:60`). Cheap; INFO |

## 3. Findings

### 3.1 Two sources of truth for "who am I and what is my role" (VERIFIED, MEDIUM)

* `AuthContext` loads the session and membership.
* `useAppSession` **separately** calls `supabase.auth.getSession()`, queries `organization_memberships` and
  `property_memberships` itself, and resolves the role with its own priority table (lines 18–110).
  `UnifiedDashboard` uses **this** one to decide which role dashboard to show.
* `useAppSession.ts:36–37` and `crm/onboarding/CrmOnboardingGate.tsx:44` contain a **hard-coded personal email
  address that forces the master-admin role** on the client. In `useAppSession`, membership roles take priority,
  so the override only applies to a user with no membership rows.

**Impact:** two components can disagree about the user's role (for example, after a membership change, one
reloads and the other is cached). The email override is a maintainability and security smell. Whether it
grants anything beyond UI depends on server-side checks, which are outside this audit (UNKNOWN). Per the project
rules, auth logic was **not** changed. This is reported for a human decision.

### 3.2 Three cache layers with separate invalidation (VERIFIED, MEDIUM)

`DataCacheContext` (5 min TTL, some keys persisted to localStorage), `useWidgetData` (60 s TTL, in-flight
dedupe, localStorage per user), and per-component module caches. Each has its own invalidate function.
`TicketsView` calls `invalidateCache('tickets-')` (DataCache) after a ticket is created, but a widget showing
ticket counts through `useWidgetData` has to be invalidated separately with `invalidateWidgetData`. So **stale
counts after a mutation are POTENTIAL** wherever the two layers show the same data. A separate
document (`docs/DASHBOARD_PERFORMANCE_AUDIT.md`) already flags "make cache invalidation targeted".

On the positive side (VERIFIED), user-switch hygiene is careful: `DataCacheProvider` clears all three layers
when the user changes (lines 116–140).

### 3.3 Server data copied into local state everywhere (VERIFIED pattern)

The usual shape is `const [data,setData]=useState(); const [loading,setLoading]=useState(); useEffect(fetch…)`,
repeated per component. The same lists (properties, memberships, users) are fetched and held by many components
independently ([06 §3](06_DATA_FETCHING_AUDIT.md#3-the-same-data-fetched-in-many-places-verified)). After a mutation in one
component, the others keep their copy. "Stale UI after mutations" is the expected result (INFERENCE). It's
mitigated by realtime subscriptions in some places (29 `.channel(` in 24 files).

### 3.4 Derived values stored as state (POTENTIAL, LOW)

No widespread "filter in an effect" pattern was found by grep. With 6,227 `useState` calls, some derived state
is likely, but it wasn't confirmed case by case. A future refactor should check each large component
(`useState` that only mirrors props, such as `TicketFlowMap.tsx:159–161`, which syncs `activePropertyId` from the
`propertyId` prop in an effect).

### 3.5 Loading and error states

Usually present, but per component and inconsistent: some show a loader, some keep the old data and refresh
quietly (`DieselAnalyticsDashboard`), and some swallow errors with `console.error` only. The ticket page sets
`fetchError` (VERIFIED). No shared error boundary exists per feature (only route-level `error.tsx` files
where present).

## 4. Recommendation (justified by the problems above, not by fashion)

1. **Memoize the `DataCacheContext` value and stop `getCachedData` from depending on `cache`** (read through
   a ref). Small change, removes the cross-component re-render and resubscribe chain.
2. **Pick one session/role source.** Have `useAppSession` read from `AuthContext` rather than re-query
   (needs owner sign-off, because it touches auth).
3. **Shared read hooks for repeated lists** (`useProperties(orgId)`, `useOrgMembers(orgId)`) on top of the
   **existing** `useWidgetData` cache, which already does in-flight dedupe. A new library isn't needed to fix
   the problems found. React Query would only be worth its migration cost if a later phase finds that
   mutation/invalidation bugs are widespread.
