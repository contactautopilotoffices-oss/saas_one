# 11 — Consolidated findings and priorities

[← 10 Modules](10_MODULE_REACT_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md)

Ranked by **actual risk and business impact**, not by line count. "Verified" = read in source and/or measured;
"Potential" = plausible, not proven; nothing here was profiled in a browser.

Severity: **CRITICAL** serious app or security risk · **HIGH** significant correctness/reliability ·
**MEDIUM** meaningful engineering problem · **LOW** minor · **INFO** observation.

No CRITICAL React-level finding was verified. Security questions (client-side role logic, RLS) are flagged
for a separate security audit.

---

### R-01
| | |
|---|---|
| Severity | **HIGH** · Verified (by code path; not reproduced in a browser) |
| Module | Ticketing |
| File / symbol | `app/tickets/[ticketId]/page.tsx` → `fetchTicketDetails` (line 452–456) and `TicketDetailPage` guard (`UUID_REGEX`, line 154; redirect line 166) |
| Evidence | After loading, the page rewrites the address bar to `/tickets/<ticket_number>` (e.g. `TKT-…`) with `window.history.replaceState`. The guard redirects **any non-UUID** ticket id to `/`. `fetchTicketDetails` even contains logic for looking a ticket up by number (lines 418–439), but the guard prevents it from being reached |
| Actual problem | **Reloading a ticket page, or opening a copied ticket link, sends the user to the home page** instead of the ticket |
| User / business impact | Technicians and admins can't share or bookmark ticket links; a refresh mid-task loses the ticket |
| Technical impact | Two pieces of code disagree about what a valid ticket URL is |
| Direction | Either stop rewriting the URL, or let the guard accept the ticket-number format and resolve number → id (the secondary loads currently use the raw `ticketId` param, so they need the resolved UUID) |
| Complexity / regression risk | Low / Medium (many entry links) |
| Required tests | Load by UUID → reload at number URL → ticket shows; invalid string → redirect |

### R-02
| | |
|---|---|
| Severity | **HIGH** · Verified |
| Module | All |
| File / symbol | No `app/**/error.tsx`, no `global-error.tsx`; one class boundary (`agents/TabBoundary.tsx`) |
| Evidence | `find app -name error.tsx` → 0 |
| Actual problem | Any render exception in any widget unmounts the entire page to Next's default error screen |
| Impact | One bad record (e.g. a `null` field read in a 3,000-line dashboard) blanks the whole dashboard for that user |
| Direction | Add `error.tsx` at `(dashboard)`, `property/[propertyId]`, `tickets`, plus `global-error.tsx`; reuse `TabBoundary` around dashboard tabs |
| Complexity / risk | Low / Very low (additive) |
| Tests | A component that throws → fallback renders, the rest of the page stays |

### R-03
| | |
|---|---|
| Severity | **HIGH** · Verified (code reading) |
| Module | Ticketing (list) |
| File / symbol | `frontend/components/dashboard/TicketsView.tsx` → `handleCreated` effect (826–852), `fetchTickets` (710), `buildUrl` (672) |
| Evidence | The effect depends only on `[invalidateCache]` (stable), so the listener keeps the first render's `fetchTickets`, which closes over the initial filter state |
| Actual problem | After a ticket is created, the list reloads with the **initial** filters while the controls show the current ones |
| Impact | Users see tickets that don't match the visible filter (or miss ones that do) |
| Direction | Keep the latest `fetchTickets` in a ref used by the listener |
| Complexity / risk | Low / Low |
| Tests | Set a filter → dispatch `ticket-created` → assert the request URL includes the filter |

### R-04
| | |
|---|---|
| Severity | **HIGH** · Verified |
| Module | Data layer (all) |
| File / symbol | `lib/database.types.ts` (`export type Database = any;`, UTF-16, unused); 14 `Ticket` and 25 `Property` interfaces |
| Evidence | The shared `TicketStatus` has `paused` but no `blocked`; the ticket page's copy has `blocked` but no `paused`; the DB also uses `on_hold`, `reopened`, `cancelled` |
| Actual problem | Queries and status handling aren't type-checked against the real schema |
| Impact | Schema or enum changes break screens silently at runtime |
| Direction | Generate Supabase types; make `frontend/types/ticketing.ts` the single source; reconcile with the DB enum |
| Complexity / risk | Medium / Low (types only; surfaces existing errors) |
| Tests | `tsc` in CI |

### R-05
| | |
|---|---|
| Severity | **MEDIUM** · Verified |
| Module | Shared (cache) → Diesel, Ticket flow map, 31 consumers |
| File / symbol | `frontend/context/DataCacheContext.tsx` `getCachedData` (65–73), provider value (143–145); `DieselAnalyticsDashboard.tsx` 241–268; `TicketFlowMap.tsx` 137–146 |
| Evidence | `getCachedData` depends on `cache`; the provider value is an unmemoized object |
| Actual problem | Every cache write re-renders all consumers and re-runs dependent effects; the diesel realtime channel unsubscribes and re-subscribes |
| Impact | Wasted renders and requests; possible missed live updates during resubscribe (Potential) |
| Direction | Read `cache` through a ref; `useMemo` the value |
| Complexity / risk | Low / Low–Medium (31 consumers; behaviour should be identical) |
| Tests | Render-count test; diesel channel subscribe count |

### R-06
| | |
|---|---|
| Severity | **MEDIUM** · Verified |
| Module | All (data access) |
| File / symbol | 82 TSX files with browser `supabase.from()`; `stock/StockItemList.tsx` 76 / 97 / 156 |
| Evidence | Single delete goes direct to Supabase; bulk delete goes through the API with checks (`route.ts:86–88`); the team had to add DB trigger `20261026100002_stock_list_guards.sql` to cover browser writes |
| Actual problem | Business rules are duplicated between API routes and DB triggers/RLS; which path is used is decided per call site |
| Impact | Rules drift; one screen can do what another forbids |
| Direction | One write path per table (prefer API routes for mutations); start with stock |
| Complexity / risk | Medium / Medium |
| Tests | API tests per mutation; remove browser mutation and assert UI uses the API |

### R-07
| | |
|---|---|
| Severity | **MEDIUM** · Verified |
| Module | Auth / session (UI side) |
| File / symbol | `frontend/hooks/useAppSession.ts` (18–110) vs `frontend/context/AuthContext.tsx`; hard-coded email in `useAppSession.ts:36–37` and `crm/onboarding/CrmOnboardingGate.tsx:44` |
| Evidence | Two independent session/membership loaders with different role-priority and `is_active` rules; a personal email forces the master-admin role in client code |
| Actual problem | Two sources of truth for role; an individual's email ships in the JS bundle |
| Impact | Possible role mismatch between screens; privacy and maintainability issue. Server-side effect UNKNOWN |
| Direction | **Owner decision required** (auth is out of scope for unprompted change): derive `useAppSession` from `AuthContext`; replace the email check with a DB flag |
| Complexity / risk | Medium / Medium–High (auth) |
| Tests | Role resolution unit tests for both hooks before merging them |

### R-08
| | |
|---|---|
| Severity | **MEDIUM** · Verified |
| Module | Ticketing, dashboards |
| File / symbol | Ticket page (5,015 lines, 61 `useState`, 43 data calls in one component); `OrgAdminDashboard` (77 `useState`, 9 in-file components, `any` props); 282/181 lines duplicated with Master/Property dashboards |
| Actual problem | Excessive responsibilities; any change risks unrelated regressions; untestable as units |
| Impact | Slower, riskier delivery on the most-used screens |
| Direction | Extract pure rules → data hook → panels, one at a time, after R-09 tests exist |
| Complexity / risk | High / High |
| Tests | Characterization tests first (R-09) |

### R-09
| | |
|---|---|
| Severity | **MEDIUM** · Verified |
| Module | Ticketing, PPM, stock, utilities |
| Evidence | No UI/behaviour tests for the ticket page, list, flow map, PPM, stock, utilities; the only CI workflow runs 2 requisition tests |
| Impact | R-01 and R-03 shipped unnoticed; refactors (R-08) are unsafe without a net |
| Direction | Ticket-page role/action tests; `npm test` + CI (type-check, lint ignoring `public/`, suites) |
| Complexity / risk | Medium / None |

### R-10
| | |
|---|---|
| Severity | **MEDIUM** · Verified (warnings) / mixed |
| Module | Many |
| Evidence | 206 `exhaustive-deps` warnings; confirmed bug: `TicketsView.tsx:612` omits `floorFilter`, so the floor filter isn't written to the URL. Confirmed harmless: `TicketsView.tsx:987` (`priorityOrder` is constant) |
| Direction | Triage file by file starting with ticketing and HR (`HRTicketsContent` 9). Don't blanket-add dependencies |
| Complexity / risk | Low per case / Medium if done in bulk |

### R-11
| | |
|---|---|
| Severity | **LOW** · Verified (fixed on branch) |
| File | `app/tickets/[ticketId]/page.tsx` guard before hooks; `payment-urgency/NewTaskModal.tsx`, `TaskDetailsModal.tsx` |
| Note | Rules-of-Hooks violations, fixed in commit `b7dc814b` (not on `main`). The payment-urgency modals are in an **unreachable prototype**, so their user impact was nil |
| Direction | Merge `b7dc814b`; add `react-hooks/rules-of-hooks` as a CI-blocking lint rule |

### R-12
| | |
|---|---|
| Severity | **LOW** · Potential |
| Evidence | Ticket page has no request cancellation (only 96/319 fetching files use `AbortController`); realtime callback captures the first-render `userId` (line 378, currently harmless) |
| Direction | Cancel on `ticketId` change; read `userId` from a ref |

### R-13
| | |
|---|---|
| Severity | **LOW** · Verified pattern / Potential impact |
| Evidence | `xlsx` static in 17 files, `exceljs` 8, `jspdf` 6, `recharts` 7, `framer-motion` 230; root `template.tsx` animates every route; no list virtualization; `TicketsView` appends pages indefinitely |
| Direction | Move export/import libraries to `import()` on click (pattern already used in 4 files); measure with bundle analysis before more |

### R-14
| | |
|---|---|
| Severity | **LOW** · Potential |
| Evidence | Hydration-mismatch-prone initial state: `MeetingRoom.tsx:275`, `ResumesView.tsx:833`, `TicketFlowMap.tsx:122` |
| Direction | Initialize in an effect or guard with a mounted flag |

### R-15
| | |
|---|---|
| Severity | **LOW** · Verified |
| Evidence | `GlobalContext` seeded with `MOCK_ORG` (1 consumer); unused duplicates `tickets/TicketDetail.tsx` (1,043 lines) and `payment-urgency/*`; 4 `deprecated/` components; demo routes (`loader-test`, `simple-test`, `test-loader`, `design-lab`, `cc-preview`) in production |
| Direction | Separate, reviewed clean-up PR |

### R-16
| | |
|---|---|
| Severity | **LOW** · Potential |
| Evidence | Index keys on removable rows with inputs (`SOPTemplateFormModal.tsx:1401`, `TenantTicketingDashboard`, `HRTicketDetailModal`, `ProcurementRequestList`) |
| Direction | Use stable ids when touching those lists |

### R-17 (INFO: strengths to preserve)
* All role dashboards and 40 org-admin tabs lazy-loaded (`UnifiedDashboard.tsx:32–44`).
* Ticket list: server pagination plus debounced search.
* `useWidgetData`: in-flight dedupe plus per-user cache, cleared on user switch.
* Recruitment module: single API client, `AbortController` everywhere, 0 `any`, 112 tests. This is the internal reference design.
* No secrets in client code; the service-role client is never imported by client files.
