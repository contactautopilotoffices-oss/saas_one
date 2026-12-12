# 09 — Testability and reusability

[← 08 TypeScript](08_REACT_TYPESCRIPT_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [10 Modules →](10_MODULE_REACT_AUDIT.md)

## 1. What the test suite covers (VERIFIED)

| Measure | Count |
|---|---:|
| Test files (`tests/**/*.test.*`) | 289 |
| Browser / React-rendering tests (Playwright, esbuild fixture, react-test-renderer) | 43 files reference a renderer; 27 are `*.browser.test.*` |
| Tests that read component **source text** and assert with regex (not behaviour) | ≥ 10 (e.g. `tests/org-dashboard-tabs.test.mjs` reads `OrgAdminDashboard.tsx` as a string) |
| Runner | `node --test` / `tsx --test`, each area with its own `npm run test:*` script. **No single `npm test`** |
| CI | One workflow (`.github/workflows/requisition-approval-checks.yml`) runs 2 requisition test files. **Nothing else runs on PRs** |

Tests by area (file count): candidates **112** · petty-cash 23 · whatsapp 22 · ai-layer 20 · ticketing 13 ·
hr-assistant 11 · invoices 10 · hr 8 · others ≤ 6.

## 2. Coverage gaps in critical workflows (VERIFIED)

| Workflow | React component(s) | Component / behaviour tests |
|---|---|---|
| **Ticket detail**: claim, start, pause, complete, validate, reassign, comments, materials | `app/tickets/[ticketId]/page.tsx` | **None.** `tests/ticketing/*` (13 files) test backend classifiers, SLA and the Pratiksha agent, not the page |
| Ticket list and filters | `TicketsView.tsx` | Only mentioned in a source-text access test (`ops-admin-ticket-meeting-access.test.mjs`) |
| Ticket assignment (drag and drop) | `ops/TicketFlowMap.tsx` | Same source-text test only |
| PPM | `ppm/*` (incl. `PPMCalendar`, 1,998 lines) | **None** (`ppm-destructive-guards.test.ts` covers the backend) |
| Inventory | `stock/*` | **None** for components (DB tests exist: `stock-from-requisition-db.test.mjs`) |
| Utility logging and analytics | `electricity/*`, `diesel/*`, `water/*` | **None** |
| Role dashboards | `OrgAdminDashboard`, `PropertyAdminDashboard`, `MasterAdminDashboard` | Tab-wiring source tests plus some dashboard scope tests |
| Recruitment | `candidates/*` | **Strong**: 112 files, many real browser tests |
| Petty cash | `pettyCash/*` | Good: workflow, API, sidebar, browser and notification tests |

**Reading:** test effort follows recent feature work (recruitment, petty cash, WhatsApp), not business risk. The
core facility-management loop (ticket → assignment → resolution → validation) has **no UI-level test**.
Both bugs found in this audit (ticket refresh redirect R-01, stale filters R-03) sit in that untested area.

## 3. Why the critical components are hard to test (VERIFIED)

| Component | Coupling that blocks unit testing |
|---|---|
| Ticket page | Creates its own Supabase client (`createClient()`) and calls `supabase.auth.getUser()`, `supabase.from(...)` and `fetch` inside handlers. Permission and status rules are inline in JSX conditions and handlers. You need a full browser, a fake Supabase and fake APIs to test "MST can claim" |
| `OrgAdminDashboard` | 77 `useState` and direct queries in effects; sub-components with `any` props declared in the same file |
| `TicketsView` | Reads and writes `useRouter` / `useSearchParams` / `usePathname`, the global `window` events, and `DataCacheContext` |
| `DieselAnalyticsDashboard` | Supabase client, realtime channel and cache context all inside the component |

**Testable pockets that already exist:** pure helpers in `backend/lib/*` (e.g. `crm/seatRequirement`,
`ticketing/*`) are imported by components *and* tested on their own. That's the pattern to extend: move rules out
of components into pure functions, then test the functions.

## 4. Reusability

| Observation | Evidence |
|---|---|
| Shared UI is small | 37 files / 7.5k lines in `components/ui` + `components/shared` (2.3 % of TSX) |
| Same name, different implementations | `TicketCreateModal.tsx` ×2, `CameraCapture.tsx` ×2, `HostAutoComplete.tsx` ×2, `ui.tsx` ×3, `charts.tsx` ×2 |
| Copy-paste dashboards | 282 / 181 identical lines shared between admin dashboards ([01 §6](01_COMPONENT_INVENTORY.md#6-duplicate-and-near-duplicate-components-verified-by-name-and-line-comparison)) |
| Spreadsheet loggers | `ElectricitySpreadsheetLogger.tsx` (1,483) and `DieselSpreadsheetLogger.tsx` (1,323) solve the same problem (grid entry of meter readings) separately. Whether the code overlaps wasn't measured (POTENTIAL) |
| Tables | 18 "Table/List" components; no shared data-table component (no generic `DataTable` found) |

## 5. Tests to add first (order by risk)

1. Ticket page per role: render with a fake ticket and assert which action buttons show. Then one test per status
   action asserting the request sent. That's a characterization net before any refactor.
2. Ticket refresh: load `/tickets/<uuid>`, reload at `/tickets/TKT-…`, assert the ticket shows (fails today, R-01).
3. `TicketsView`: apply a filter, dispatch `ticket-created`, assert the refetch URL keeps the filter (fails today, R-03).
4. A `DataCacheContext` render-count test (guards the memoization fix).
5. Add `npm test` plus a CI workflow running type-check, lint (with `public/` ignored) and the existing suites.
