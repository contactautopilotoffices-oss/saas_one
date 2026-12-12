# 06 — Data fetching inside React

[← 05 Server/client](05_SERVER_CLIENT_BOUNDARY_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [07 Performance →](07_RENDERING_PERFORMANCE_AUDIT.md)

## 1. Mechanisms in use (VERIFIED)

| Mechanism | Size |
|---|---|
| `fetch('/api/…')` from components | 988 call sites in 319 TSX files |
| Browser Supabase queries `supabase.from('table')` | 282 in 82 TSX files (+4 `.ts` in `frontend/`) |
| Supabase realtime `.channel(...)` | 29 in 24 files |
| `AbortController` | 96 files |
| Shared fetch helpers | `useWidgetData` (module cache, in-flight dedupe, 60 s TTL; 25 files), `DataCacheContext` (31 files), `candidates/api.ts` (11 importers), `invoices/invoiceUi.tsx`, `task-manager/meetings/pieceStore.ts` |
| Data-fetching libraries | None |

**Main pattern:** `useEffect` → `fetch` or Supabase query → `useState` for data, loading and error, written by
hand in each component. Recruitment (`candidates`) is the exception: it goes through `candidates/api.ts`,
which is why that module shows only 2 raw `fetch` calls ([10](10_MODULE_REACT_AUDIT.md)).

## 2. Traced flows

### 2.1 Dashboard load
`app/(dashboard)/[orgId]/dashboard/page.tsx` (server, 6 lines) → `UnifiedDashboard` (client) →
`useAppSession` effect (`auth.getSession` + 2 membership queries) → lazy role dashboard chunk →
e.g. `OrgAdminDashboard` effects query `organization_memberships`, `organizations`, `properties`,
`property_features`, `property_memberships`, `users` directly (lines 522–910) → each widget fetches its own data
(some through `useWidgetData`, which `UnifiedDashboard` prefetches with `prefetchWidgetData` /
`commandCenterPrefetchUrls`).
**VERIFIED:** the session/membership data is loaded **twice** (AuthContext and useAppSession, see
[04 §3.1](04_STATE_MANAGEMENT_AUDIT.md#31-two-sources-of-truth-for-who-am-i-and-what-is-my-role-verified-medium)).
`docs/DASHBOARD_PERFORMANCE_AUDIT.md` separately documents a ticket-summary endpoint doing 11 + 7P queries. That
wasn't re-verified here.

### 2.2 Ticket list (`frontend/components/dashboard/TicketsView.tsx`)
Filters live in state and the URL → `buildUrl(offset)` (line 672) → `fetch('/api/tickets…')`, paginated
(`PAGE_SIZE = 100`, line 632, `hasMore`) plus `/api/tickets/filter-options` (769). Debounced 300 ms for search
(line ~667). Cached through `DataCacheContext` (`hasCacheHit`).
**Good:** server-side pagination and debounce. **Bugs:** stale filters after "ticket created" and floor filter
missing from the URL ([03 §2–3](03_REACT_HOOKS_AUDIT.md#2-stale-closure-ticket-list-refetches-with-old-filters-verified-high)).

### 2.3 Ticket details (`app/tickets/[ticketId]/page.tsx`)
`auth.getUser()` → ticket query **directly from the browser** with 5 joins (414–445) → 8–10 parallel secondary
loads via `Promise.all` (459–520), mixing Supabase (`ticket_activity_log`, `ticket_comments`, escalations) and
API (`/assets`, `/procurement/requests`, `/features`, `/people-roles`) → realtime channel refetches on changes.
After **every** action (claim, complete, validate, reassign…), the page calls `fetchTicketDetails(userId, true)`,
which **re-runs all secondary loads** (lines 640, 673, 1000–1271: 11 call sites). **VERIFIED.** Adding a comment
also triggers the realtime refetch of comments, so a single action may fetch the same lists twice (INFERENCE).
No `AbortController`.

### 2.4 Ticket assignment (`frontend/components/ops/TicketFlowMap.tsx`)
Drag and drop (`@dnd-kit`) → reads `/api/tickets/flow` (258) and `properties` directly (211). Uses an
`abortControllerRef` (good). Cache sync effect re-runs on every cache write ([03 §4](03_REACT_HOOKS_AUDIT.md#4-cache-context-drives-effects-in-other-components-verified-medium)).

### 2.5 Procurement
48 components, 93 `fetch` calls, 7 direct queries. The largest is `CatalogManagerTable.tsx` (2,276 lines, 12 fetches).
Mostly API-based, which is consistent.

### 2.6 Inventory (stock): two write paths for the same table (VERIFIED, MEDIUM)
`frontend/components/stock/StockItemList.tsx`:
* **List:** `supabase.from('stock_items').select('*').eq('property_id', …)` (line 76), with **no limit**.
* **Single delete:** `supabase.from('stock_items').delete().eq('id', itemId)` **straight from the browser** (line 97).
* **Bulk delete:** `fetch('/api/properties/${propertyId}/stock/items', { method: 'DELETE' })` (line 156).
  The API checks auth, refuses with 409 when the property uses the requisition catalog
  (`app/api/properties/[propertyId]/stock/items/route.ts:86–88`), and checks that the items belong to the property.

The browser path skips those API checks. The team noticed this class of problem: migration
`supabase/migrations/20261026100002_stock_list_guards.sql` adds a DB trigger because *"stock list rules were
enforced only in the API routes, but stock_items RLS lets property members write rows straight from the browser."*
So the **business rule now lives in two places** (API and trigger) and must be kept identical. Whether the trigger
is deployed in production is UNKNOWN (read-only audit).

### 2.7 Utility analytics (diesel / electricity)
`DieselAnalyticsDashboard.tsx`: requests are started in parallel (property, generators, readings), the tariff
lookup is one request per property (performance plan Phase 5.1), results are cached with a 60 s freshness check,
and a realtime channel triggers a refresh. Well optimised by hand, but tied to the cache-context re-render chain
([03 §4](03_REACT_HOOKS_AUDIT.md#4-cache-context-drives-effects-in-other-components-verified-medium)).
Electricity: 20 components, 52 fetches, 9 direct queries.

## 3. The same data fetched in many places (VERIFIED)

| Data | Independent fetch sites |
|---|---|
| Property list / property rows (`from('properties')` or `/api/…/properties`) | **48 files** (49 direct queries) |
| Organization / property memberships | **24 files** (51 direct queries) |
| `users` | 21 direct queries |
| `tickets` | 25 direct queries, plus `/api/tickets*` |

Each copy has its own loading state, error handling, and idea of what an "active" row is. Filters vary by
call site, for example `.or('is_active.is.null,is_active.eq.true')` in `useAppSession.ts` against
`.eq('is_active', true)` elsewhere. That's a **duplicated business rule (VERIFIED in these two places)**, and
different screens may show different member counts (POTENTIAL).

## 4. Cross-cutting

| Concern | Status |
|---|---|
| Request deduplication | Only in `useWidgetData` (in-flight Map). Elsewhere, two components mounting together send two identical requests (INFERENCE from the code shape) |
| Cancellation / stale responses | 96 of 319 fetching files use `AbortController`. The ticket page doesn't |
| Pagination | Present in the ticket list (100/page). Missing in several browser `select('*')` lists (e.g. `StockItemList` line 76). Supabase caps at 1,000 rows by default, so very large lists would be silently cut (POTENTIAL) |
| Optimistic updates | Ad hoc (e.g. `setItems(items.filter(...))` after a delete in `StockItemList:100`); no rollback on failure |
| Error handling | Per component; many `console.error` only |

## 5. Direction (no new library required)

1. **Pick one write path per table.** Mutations go through API routes, or through RLS plus triggers, but not both.
   Stock is the model case: the browser delete can move to the existing API.
2. **Shared read hooks** (`useProperties`, `useMemberships`) built on the **existing** `useWidgetData`, which already
   dedupes and caches. That removes ~70 duplicate fetch sites without a migration.
3. **Ticket page:** after an action, refetch only the piece that changed instead of all 8–10 datasets.
4. Consider React Query **only** if (1)–(3) show that cache invalidation after mutations is the main
   remaining source of bugs. Its migration cost touches ~400 files.
