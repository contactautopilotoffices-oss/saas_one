# 10 — Module-by-module React review

[← 09 Testability](09_COMPONENT_TESTABILITY_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [11 Findings →](11_REACT_FINDINGS_AND_PRIORITIES.md)

Columns in the stats lines: files · lines · `useState` · `useEffect` · `fetch('/api')` · Supabase `.from()` ·
realtime channels · `AbortController` · `any`. All counts are for `frontend/components/<module>/` unless stated (VERIFIED).

---

## Ticketing (core): **highest risk**
* **Entry points:** `app/tickets/[ticketId]/page.tsx` (detail, 5,015 lines) · `dashboard/TicketsView.tsx` (list, 1,527) ·
  `ops/TicketFlowMap.tsx` (assignment, 867) · `tickets/TenantTicketingDashboard.tsx` (1,097) · role dashboards
  (`MstDashboard`, `StaffDashboard`, `TenantDashboard`).
* **Stats:** `tickets/` 10 · 4,918 · 93 · 13 · 22 · 1 · 1 · 0 · 25 — `ops/` 11 · 2,757 · 33 · 11 · 4 · 3 · 3 · 2 · 22.
* **State:** local `useState` (61 in the detail page), URL params in the list, `DataCacheContext` cache.
* **Data:** the detail page mixes direct Supabase reads and API reads; the list is API with pagination.
* **Issues:** R-01 refresh redirect, R-03 stale filters, floor filter not in the URL (R-10), 14 conflicting
  `Ticket` types (R-04), no UI tests, `tickets/TicketDetail.tsx` (1,043 lines, API-based) **isn't imported anywhere**
  (an older duplicate of the detail page; VERIFIED by name search).
* **Shared components used:** `ui/Loader`, media capture, `ThemeContext`. Little else is shared.

## PPM
* **Entry:** `ppm/PPMCalendar.tsx` (1,998), `AMCContracts.tsx` (530), `PPMReports`, `PPMCompliance`.
* **Stats:** 5 · 3,205 · 57 · 6 · 19 · 0 · 0 · 0 · 9.
* API-only data access (consistent). 39 `useState` in the calendar. `recharts` and `xlsx` are static imports in the reports.
* **Gaps:** no component tests. The calendar mixes layout, CRUD and fetching.

## Procurement
* **Entry:** `dashboard/ProcurementDashboard.tsx` (1,760), `procurement/CatalogManagerTable.tsx` (2,276),
  `MonthlyRequisitionsTab.tsx` (1,767), `ProcurementCatalogModal.tsx` (1,575).
* **Stats:** 48 · 25,097 · 497 · 56 · 93 · 7 · 0 · 0 · 149.
* Mostly API. Index keys on editable request rows (`ProcurementRequestList`). `payment-urgency/` is an **unused prototype on mock data**.
* **Tests:** requisition-approval tests (the only module in CI) and reapproval browser tests.

## Rostering
* `roster/RosterDashboard.tsx` (737), `RosterBoard.tsx` (340). **Stats:** 5 · 1,702 · 35 · 3 · 10 · 0.
* Small and API-based; one test (`roster-shift-colors`). **Low risk.**

## SOP checklists
* `sop/SOPTemplateFormModal.tsx` (2,277), `SOPChecklistRunner.tsx` (2,190), `SOPCADConfigModal.tsx` (1,649),
  `SOPCompletionDetail.tsx` (1,512).
* **Stats:** 20 · 17,765 · 238 · 42 · 52 · 14 · 1 · 0 · **247** (the highest `any` density of any module).
* Index keys on removable items with inputs (`SOPTemplateFormModal.tsx:1401`). The checklist runner is used by field
  staff on phones, so its performance matters (profile it).
* **Tests:** 6 checklist tests (visibility, AI review, refresh state, parameters, WhatsApp time).

## Inventory (stock)
* `stock/StockDashboard`, `StockItemList`, `StockReportView` (693), `BarcodeScannerModal` (689).
* **Stats:** 13 · 4,938 · 82 · 16 · 12 · 9 · 0 · 0 · 13.
* **Two write paths for `stock_items`** (browser delete vs API bulk delete) and an unbounded list query
  ([06 §2.6](06_DATA_FETCHING_AUDIT.md#26-inventory-stock-two-write-paths-for-the-same-table-verified-medium)).
  There are DB tests but no component tests.

## Utility logging (electricity / diesel / water)
* **Electricity** 20 · 9,436 · 199 · 20 · 52 · 9 — **Diesel** 11 · 5,753 · 109 · 17 · 27 · 6 · 1 — **Water** 6 · 2,024 · 50 · 5 · 14 · 5.
* Two separate ~1,400-line spreadsheet loggers; three analytics dashboards on `recharts`.
* Diesel analytics is carefully optimised but caught in the cache re-render chain
  ([03 §4](03_REACT_HOOKS_AUDIT.md#4-cache-context-drives-effects-in-other-components-verified-medium)).
* **No tests.**

## Vendor management
* `vendors/VendorManagement.tsx` (553), `VendorDashboard.tsx` (410); `vendor/` modals.
* **Stats:** 3 · 1,225 · 31 · 3 · 13 · 0 + 3 · 697. API-based. There are two folders (`vendor/` and `vendors/`)
  for one domain. **Low–medium risk.**

## VMS (visitors)
* `vms/VMSAdminDashboard.tsx` (906), `VMSOrgVisitorDashboard.tsx` (815); `vms-face/` (face check-in, 1,019 / 934).
* **Stats:** 8 · 3,679 · 58 · 11 · 13 · 0 — face 5 · 2,649 · 48 · 9 · 14 · 0.
* API-based. The face module uses MediaPipe (browser-only, loaded from `public/t/mediapipe`).

## Meeting rooms
* `meeting-rooms/AdminBookingList.tsx` (1,332), `TenantRoomBooking.tsx` (1,022). **Stats:** 11 · 5,724 · 111 · 25 · 29 · 5 · 2.
* Has backend tests (`test:meeting-rooms`). `AdminRevenuePanel` imports `backend/lib/meetingRooms/revenue` (shared pure logic: good).

## Analytics and reporting
* `analytics/` is small (session tracking). `reports/PropertyOverviewReport.tsx` is **2,024 lines in a single file**,
  with 1 fetch and 20 `useState`, mostly rendering and calculation. `app/property/[propertyId]/reports/requests/page.tsx` has 1,815 lines.
* **Risk:** calculation correctness. These reports drive management decisions, and their numbers aren't tested.

## Asset management
* `assets/` 10 · 2,096 · 62 · 9 · 14 · 0. Small components, API-based, `recharts` in `AssetReportsView`. **Low risk.**

## CRM
* 47 · 18,779 · 335 · 51 · 75 · 0 · 0 · 0 · 108. `LeadDetailDrawer.tsx` (1,667, 20 fetches).
* API-only (consistent). Shares pure helpers with the backend (`seatRequirement`, `cityGroups`), which are tested.
  The hard-coded email role check is in `crm/onboarding/CrmOnboardingGate.tsx:44`.

## HR and recruitment
* **HR:** 26 · 16,655 · 232 · 49 · 31 · 0 · 1 · 8 · 176. `HRTicketsContent.tsx` (2,956) has the most `exhaustive-deps` warnings (9).
  `HRTicketDetailModal.tsx` (2,017) is a second ticket-detail UI for HR tickets, so ticketing UI is built three times.
* **Recruitment (`candidates/`):** 79 · 23,035 · 833 · 163 · 2 · 0 · 0 · **113 AbortController** · **0 any**.
  **This is the best-structured module:** one API client (`candidates/api.ts`), cancellation everywhere, typed, and
  112 test files. Use it as the internal reference for other modules.

---

## Ranking: most problematic modules (by risk, not size)

| Rank | Module | Why |
|---|---|---|
| 1 | Ticketing | Core workflow; verified bugs R-01, R-03, R-10 (floor filter); 5k-line page; 3 ticket-detail UIs; type drift; no UI tests |
| 2 | Role dashboards | Copy-paste between 3 admin dashboards; 56–77 `useState`; direct queries; `any` props |
| 3 | Inventory | Duplicated write paths and business rules (API + DB trigger); unbounded lists |
| 4 | SOP checklists | Very large modals; highest `any`; index keys on editable lists; field-critical |
| 5 | Utility logging | No tests; duplicate logger implementations; cache re-render chain |
