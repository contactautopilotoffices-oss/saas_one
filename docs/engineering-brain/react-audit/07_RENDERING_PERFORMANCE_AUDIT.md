# 07 — Rendering and performance (static analysis)

[← 06 Data fetching](06_DATA_FETCHING_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [08 TypeScript →](08_REACT_TYPESCRIPT_AUDIT.md)

**No profiling was done.** There are no render times, FPS, bundle sizes or memory figures in this document.
Each item is labelled **(1) verified code problem**, **(2) likely risk**, or **(3) hypothesis that needs
browser profiling**.

## 1. Verified code problems

| # | Where | Problem |
|---|---|---|
| 1.1 | `frontend/context/DataCacheContext.tsx:65–73, 143–145` | Context value recreated on every cache write. **All 31 consumers re-render**, and dependent effects re-run, including a Supabase channel resubscribe in `DieselAnalyticsDashboard` ([03 §4](03_REACT_HOOKS_AUDIT.md#4-cache-context-drives-effects-in-other-components-verified-medium)) |
| 1.2 | `app/tickets/[ticketId]/page.tsx` | 61 `useState` in one component → any state change (a comment keystroke, a toast, upload progress) re-renders the entire ~3,500-line JSX tree. Whether this is perceptible is category (3) |
| 1.3 | Ticket page actions | Every action re-fetches the ticket **and all 8–10 secondary datasets** (11 call sites of `fetchTicketDetails(userId, true)`), then each `setState` triggers a render |
| 1.4 | `xlsx` imported statically in **17** files (incl. client components `crm/ImportWizard.tsx`, `ppm/PPMReports.tsx`, `audit/InternalAuditView.tsx`, `procurement/SitePricingAdminTab.tsx`, `electricity/FacilityConfigImportModal.tsx`) | A large library loaded with the component even when the user never imports or exports. 4 other files already use `import('xlsx')` dynamically, so the pattern exists. `exceljs` is static in 8 files and `jspdf` in 6 (3 dynamic) |
| 1.5 | `recharts` static in 7 analytics components (PPM reports and compliance, assets, electricity, diesel, water, app usage) | Charts are only in analytics tabs. Those tabs are already lazy-loaded by the dashboards, so the cost lands on opening the tab, not on dashboard start (VERIFIED for tabs loaded via `next/dynamic`) |

## 2. Likely risks

| # | Where | Risk |
|---|---|---|
| 2.1 | `TicketsView.tsx:750` `setTickets(prev => [...prev, ...fetched])` | "Load more" appends pages of 100 with no virtualization (no virtualization library in the repo). After many pages, thousands of rows stay mounted |
| 2.2 | Browser `select('*')` without a limit (e.g. `StockItemList.tsx:76`) | Downloads every column of every row. Supabase's default 1,000-row cap means big properties may also be **silently truncated** (correctness risk) |
| 2.3 | `framer-motion` statically imported in **230** files, and the root `app/template.tsx` animates every page | Part of the shared bundle for every route. Cost is UNKNOWN until measured |
| 2.4 | 48 places do `.filter(...).map(...)` / `.sort(...).map(...)` inline in JSX | Cheap for small arrays. Matters only on large lists in components that re-render often (combine with 1.2) |
| 2.5 | Index keys: `key={i}` / `key={idx}` in **371** places (200 files) | Most are static skeletons or read-only rows (fine). Risky where list items can be removed and contain inputs, e.g. `SOPTemplateFormModal.tsx:1401` (items removable at line 529, inputs at ~1461), `TenantTicketingDashboard`, `HRTicketDetailModal`, `ProcurementRequestList`. The inputs are controlled, so values stay correct. Focus, animation state and any uncontrolled children can jump to the wrong row after a delete |
| 2.6 | Role dashboards hold dozens of `useState` at the top (`OrgAdminDashboard` 77, `MasterAdminDashboard` 56) | A state change for one tab re-renders the shell. Lazy tabs limit the loaded code, but not the re-renders of mounted ones |

## 3. Hypotheses that need profiling

* Typing in the ticket-page comment box feels slow on low-end Android devices (1.2).
* Opening the diesel or electricity analytics while other tabs write to the cache causes visible flicker (1.1).
* Dashboard time-to-data is dominated by the client-side session → role → widget waterfall
  ([05 §2.4](05_SERVER_CLIENT_BOUNDARY_AUDIT.md#24-big-data-screens-fetch-after-hydration-verified-pattern-inference-on-cost)).

**How to test:** React DevTools Profiler with "highlight updates" on the ticket page and the org dashboard, plus
`next build` bundle analysis (`@next/bundle-analyzer` would need installing, which is out of scope here).

## 4. What is already done well (VERIFIED)

* All 13 role dashboards are lazy (`UnifiedDashboard.tsx:32–44`). `OrgAdminDashboard` has 40 `next/dynamic` tabs.
* `TicketsView` paginates on the server and debounces search.
* Diesel analytics parallelises independent requests and batches tariffs.
* `useWidgetData` dedupes in-flight requests.

## 5. Where memoization would and would not help

* **Would help:** the `DataCacheContext` value (`useMemo`), with `getCachedData` reading `cache` through a ref.
  That fixes 1.1 at the source.
* **Would not help much:** adding `React.memo` or `useCallback` around pieces of the ticket page while all its state
  stays in one component. The fix there is structural (move state into the panels that use it).
* No randomly added memoization is recommended.
