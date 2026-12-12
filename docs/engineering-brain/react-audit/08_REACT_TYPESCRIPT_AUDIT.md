# 08 — TypeScript and component contracts

[← 07 Performance](07_RENDERING_PERFORMANCE_AUDIT.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [09 Testability →](09_COMPONENT_TESTABILITY_AUDIT.md)

`tsconfig.json` has `"strict": true`. `tsc --noEmit` passes on this branch (it had 2 test errors on `main`,
fixed in `b7dc814b`). The type-checker is on, but much of the code opts out of it.

## 1. Where typing is switched off (VERIFIED)

| Measure | Count |
|---|---:|
| ESLint `no-explicit-any` errors (whole repo) | **4,274**: `frontend/` 1,543 · `app/` 1,198 (mostly API routes) · `task-manager/` 1,013 · `backend/` 438 |
| `any` occurrences in TSX (`app/` + `frontend/`) | 1,642 in 245 files |
| `useState<any…>` | 146 |
| `catch (err: any)` | 279 |
| Event handlers `(e: any)` | 48 (e.g. `handleCommentChange = (e: any)` on the ticket page, line 531; `handleCreated = (e: any)` in `TicketsView`, line 827) |
| Component props typed `: any` | 19 (e.g. `OrgAdminDashboard.tsx` `PropertiesTab` 1812, `UsersTab` 2117, `PropertyModal` 2211, `UserModal` 2409) |
| `as unknown as` double casts | 75 |
| `await res.json()` (an untyped `any` result) | 832 call sites |
| `unknown` used properly | 62 |

## 2. Duplicated and conflicting domain types (VERIFIED)

| Type name | Separate definitions |
|---|---:|
| `interface Property` | 25 |
| `interface Ticket` | 14 (+1 `type Ticket`) |
| `interface Generator` | 8 |
| `interface Organization` | 7 |
| `interface DieselReading` | 5 |

A shared `frontend/types/ticketing.ts` exists, but only **8 files** import it. **The copies disagree:**

| Definition | `status` | `priority` |
|---|---|---|
| `frontend/types/ticketing.ts:11–19` (shared) | `open, waitlist, assigned, in_progress, `**`paused`**`, pending_validation, resolved, closed` | `'low' \| 'medium' \| 'high' \| 'critical'` |
| `app/tickets/[ticketId]/page.tsx:73–82` | `open, assigned, in_progress, `**`blocked`**`, resolved, closed, waitlist, pending_validation` (no `paused`) | `string` |
| `frontend/components/dashboard/TicketsView.tsx:383` | `string` | `string` |
| `frontend/components/dashboard/MstDashboard.tsx:94` | `string` | `string` |
| `frontend/components/ops/KanbanCard.tsx:9` | `string` | union, as in the shared type |

Migrations use further values (`on_hold`, `reopened`, `cancelled`), and the ticket page also compares status
against `vendor_arranged`, `pending_approval` and others (material-request statuses on the same page).
**Impact:** a new status (say, `on_hold`) won't produce a type error in any component that switches on status.
Screens can silently fall through to a default label or colour (POTENTIAL per screen; the type drift itself is VERIFIED).

## 3. No typed database layer (VERIFIED, HIGH)

`lib/database.types.ts` is a **UTF-16 file containing only `export type Database = any;`**, and **nothing imports it**.
All 282 browser Supabase queries and all server queries are therefore untyped. Selecting a renamed or removed
column compiles, then fails or returns `undefined` at runtime. The Supabase CLI can generate real types
(`supabase gen types typescript`). That's a config and tooling step for a later phase, not done here.

## 4. Weak contracts at component boundaries (examples)

| Component | Contract problem |
|---|---|
| `OrgAdminDashboard` sub-tabs | `({ properties, onCreate, onEdit, onConfigure, onDelete, onUpdateCity }: any)`: callers can pass anything |
| `TicketFlowMap` | `selectedTicket`, `selectedMst`, `properties` all `useState<any>` (lines 148–157) |
| `TaskDetailsModal` / `NewTaskModal` | Typed against `./mockData` types (`TaskLineItem`, `TEST_PROPERTIES`). The whole `payment-urgency/` folder is an **unreachable prototype** on mock data (`INITIAL_TEST_TASKS`): nothing outside the folder imports it (VERIFIED) |
| API responses | 832 `await res.json()` assignments with no runtime or compile-time shape. The app already depends on `zod` (in `package.json`), but no component validates responses with it (INFERENCE from grep; zod is used in backend code) |

## 5. Direction

1. Generate `Database` types from Supabase and type the browser client. That gives the biggest safety gain per hour.
2. Make `frontend/types/ticketing.ts` the single `Ticket` / `TicketStatus` source and reconcile it with the DB enum.
3. Type the 19 `any`-props components when they're next touched.
4. Add a lint ratchet in CI (no *new* `any`) rather than a big-bang fix.
