# 01 — Component inventory

[← Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [02 Component architecture →](02_COMPONENT_ARCHITECTURE.md)

**Method:** a read-only Node script walked every `.tsx` / `.jsx` file under `app/` and `frontend/`
(`task-manager/` and `lib/` contain no TSX). It counted lines, the `'use client'` directive in the first
5 lines, hook calls, `fetch('/api…')` calls and Supabase `.from('table')` calls. Category is assigned by
file name and folder, so it is **approximate** (a file called `…Panel.tsx` is counted as a widget even if it
is really a form).

Labels: **VERIFIED** = measured or read in source · **POTENTIAL** = likely, not proven · **INFERENCE** =
reasoned from structure · **UNKNOWN** = needs runtime or browser data.

## 1. Headline numbers (VERIFIED)

| Measure | This audit | Earlier audit said | Note |
|---|---:|---:|---|
| TSX/JSX files (`app/` + `frontend/`) | **899** (138 + 761) | ~882 | +17 since the earlier count |
| Files with an explicit `'use client'` | **831** | ~843 | The other 68 include server pages/layouts *and* plain files that become client code when a client file imports them |
| Total TSX lines | **327,078** | — | |
| Component definitions (regex: `function Xyz(` / `const Xyz = (`) | **≈2,742** | — | Several components per file is common |
| React Query / SWR / Zustand / Redux / Jotai imports | **0** | 0 | Confirmed: none in `package.json` or imports |
| `fetch('/api…')` call sites in TSX | **988** in 319 files | ~971 | |
| TSX files with a browser Supabase `.from('…')` query | **82** (282 queries) | ~108 files | Earlier figure probably also counted `.ts` and auth/storage calls; 4 more `.ts` files in `frontend/` query tables |
| Ticket detail page | **5,015 lines** | ~5,081 | `app/tickets/[ticketId]/page.tsx` (includes the 10-line hook fix on this branch) |
| `OrgAdminDashboard.tsx` | **3,548 lines** | ~3,547 | |

## 2. Size distribution (VERIFIED)

| Lines | Files |
|---|---:|
| 0–100 | 240 |
| 101–300 | 300 |
| 301–500 | 162 |
| 501–1000 | 134 |
| 1001–2000 | 50 |
| 2001+ | 13 |

* **> 300 lines: 359 files** · **> 500: 197** · **> 1,000: 63** · **> 2,000: 13**.
* 40 % of files exceed 300 lines. In a typical React codebase, 300 lines is roughly where one component
  starts to own more than one concern. That's a guide, not a rule (see §5).

## 3. Category breakdown (approximate, by name/folder)

| Category | Files | Of which client | Lines |
|---|---:|---:|---:|
| Pages / routes (`app/**/page.tsx`) | 126 | 86 | 20,778 |
| Layouts / templates | 11 | 5 | 858 |
| Providers / context | 15 | 14 | 2,588 |
| Shared UI (`components/ui`, `components/shared`) | 37 | 31 | 7,456 |
| Navigation / shell (Sidebar, Header, Tabs…) | 11 | 11 | 1,498 |
| Dashboard widgets / data display (Dashboard, Card, Panel, Chart, Report…) | 154 | 154 | 81,195 |
| Modals / dialogs / drawers | 85 | 80 | 36,123 |
| Forms / editors / builders | 29 | 28 | 9,528 |
| Tables / lists / directories | 18 | 18 | 11,984 |
| Other feature/module components | 413 | 404 | 155,070 |

**Observation (VERIFIED):** shared UI is only **2.3 % of TSX lines** (7.5k of 327k). Most UI is written
inside feature folders. §6 lists components that look designed for reuse but are duplicated.

## 4. Components over 1,000 lines (VERIFIED, all 63)

Columns: lines · `useState` calls · `useEffect` calls · `fetch('/api')` calls · Supabase `.from()` calls.
All 63 are client components.

| File | Lines | useState | useEffect | fetch | .from |
|---|---:|---:|---:|---:|---:|
| `app/tickets/[ticketId]/page.tsx` | 5015 | 61 | 2 | 23 | 20 |
| `frontend/components/dashboard/OrgAdminDashboard.tsx` | 3548 | 77 | 12 | 13 | 18 |
| `frontend/components/task-manager/TaskManagerTestingDashboard.tsx` | 3321 | 42 | 4 | 29 | 0 |
| `frontend/components/dashboard/MasterAdminDashboard.tsx` | 3077 | 56 | 10 | 10 | 12 |
| `frontend/components/hr/HRTicketsContent.tsx` | 2956 | 27 | 10 | 5 | 0 |
| `frontend/components/admin/OmnichannelNotificationSettings.tsx` | 2684 | 34 | 2 | 6 | 4 |
| `frontend/components/dashboard/PropertyAdminDashboard.tsx` | 2536 | 47 | 13 | 6 | 15 |
| `frontend/components/sop/SOPTemplateFormModal.tsx` | 2277 | 27 | 7 | 8 | 0 |
| `frontend/components/procurement/CatalogManagerTable.tsx` | 2276 | 22 | 5 | 12 | 0 |
| `frontend/components/sop/SOPChecklistRunner.tsx` | 2190 | 19 | 4 | 12 | 2 |
| `frontend/components/agents/AgentConsole.tsx` | 2186 | 33 | 8 | 6 | 0 |
| `frontend/components/reports/PropertyOverviewReport.tsx` | 2024 | 20 | 5 | 1 | 0 |
| `frontend/components/hr/HRTicketDetailModal.tsx` | 2017 | 21 | 2 | 6 | 0 |
| `frontend/components/ppm/PPMCalendar.tsx` | 1998 | 39 | 3 | 11 | 0 |
| `app/property/[propertyId]/reports/requests/page.tsx` | 1815 | 16 | 3 | 1 | 0 |
| `frontend/components/agents/AgentCredentials.tsx` | 1814 | 22 | 3 | 6 | 0 |
| `frontend/components/procurement/MonthlyRequisitionsTab.tsx` | 1767 | 46 | 2 | 7 | 4 |
| `frontend/components/dashboard/ProcurementDashboard.tsx` | 1760 | 29 | 3 | 7 | 7 |
| `frontend/components/hr/HREmployeeDirectory.tsx` | 1741 | 27 | 4 | 4 | 0 |
| `frontend/components/task-manager/TaskAssignmentDashboard.tsx` | 1718 | 31 | 3 | 7 | 0 |
| `frontend/components/crm/LeadDetailDrawer.tsx` | 1667 | 38 | 5 | 20 | 0 |
| `frontend/components/sop/SOPCADConfigModal.tsx` | 1649 | 29 | 6 | 5 | 1 |
| `frontend/components/agents/AgentTriView.tsx` | 1637 | 24 | 2 | 3 | 0 |
| `frontend/components/pettyCash/ConsolidatedOverview.tsx` | 1631 | 19 | 1 | 1 | 0 |
| `frontend/components/candidates/ResumesView.tsx` | 1621 | 54 | 14 | 0 | 0 |
| `frontend/components/procurement/ProcurementCatalogModal.tsx` | 1575 | 28 | 1 | 9 | 0 |
| `frontend/components/dashboard/TicketsView.tsx` | 1527 | 27 | 12 | 4 | 0 |
| `frontend/components/hr/HROrgChartTree.tsx` | 1526 | 8 | 5 | 0 | 0 |
| `frontend/components/sop/SOPCompletionDetail.tsx` | 1512 | 20 | 5 | 9 | 4 |
| `frontend/components/dashboard/UserDirectory.tsx` | 1499 | 27 | 2 | 11 | 2 |

The remaining 33 files are between 1,000 and 1,500 lines. Regenerate the list with the script in the
[summary](00_REACT_AUDIT_SUMMARY.md#tools-and-methods).

## 5. Large ≠ defective: what the biggest files actually do

| Component | Real responsibilities (read in source) | Verdict |
|---|---|---|
| Ticket detail page (5,015) | Loads the ticket plus 7 secondary datasets; realtime subscription; comments; status machine (claim, start, pause, complete, validate, reassign); material requests; vendor/procurement tagging; AI reclassification; photo/video upload with compression; escalation log; delete. **All in one function component** (`TicketDetailContent`) with 61 `useState`. | **Excessive responsibilities (VERIFIED).** Any edit risks unrelated regressions; see [02 §1](02_COMPONENT_ARCHITECTURE.md#1-ticket-detail-page) |
| `OrgAdminDashboard` (3,548) | Shell for ~39 tabs. 40 tabs are lazy-loaded with `next/dynamic`; the parent still owns 77 `useState`, its own ticket summary, property list, user directory state, modals. | **Mixed.** Lazy tab loading is good. The parent holding state for many tabs isn't |
| `TaskManagerTestingDashboard` (3,321) | Internal testing console with 29 API calls | Size matters less (internal tool). Name suggests a test harness shipped in prod (POTENTIAL) |
| `PPMCalendar` (1,998) | Calendar grid + schedule CRUD + 11 API calls + 39 `useState` | Calendar layout legitimately has complexity; CRUD and fetching could live outside |
| `HROrgChartTree` (1,526) | Tree layout and drawing; 8 `useState`, 0 fetches | **Not a problem in itself.** Large but mostly rendering logic with low state |

## 6. Duplicate and near-duplicate components (VERIFIED by name and line comparison)

| Evidence | Detail |
|---|---|
| Same file name in different folders | `ui.tsx` ×3, `charts.tsx` ×2, `TicketCreateModal.tsx` ×2 (`hr/` and tickets), `HostAutoComplete.tsx` ×2, `CameraCapture.tsx` ×2, `AgentAvatar.tsx` ×2 |
| Role dashboards | `OrgAdminDashboard` ∩ `MasterAdminDashboard` share **282** identical non-trivial lines (>40 chars); `OrgAdminDashboard` ∩ `PropertyAdminDashboard` share **181**. Copy-paste rather than shared widgets |
| `Ticket` interface | Defined **14 times** (see [08](08_REACT_TYPESCRIPT_AUDIT.md#2-duplicated-and-conflicting-domain-types-verified)) |
| `Property` interface | Defined **25 times** |
| `frontend/components/deprecated/` | 4 old ticket cards still in the tree (`MstActiveTicketCard`, `OpsTicketCard`, `SharedActiveTicketCard`, `SharedTicketListItem`) |

## 7. Designed for reuse but not reused (POTENTIAL)

A rough "never imported by name" grep found **~43** components in `frontend/components` with no importer.
That check is crude: it misses dynamic imports and index re-exports. Treat it as a candidate list for a
separate, careful clean-up. It is not a deletion list. The list is reproducible with the command in the summary.
