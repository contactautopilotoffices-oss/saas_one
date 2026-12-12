# 02 — Component design and separation of concerns

[← 01 Inventory](01_COMPONENT_INVENTORY.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [03 Hooks →](03_REACT_HOOKS_AUDIT.md)

How the app is put together, in one sentence (VERIFIED): **pages are mostly thin wrappers. Almost all
behaviour lives in large client "feature" components that fetch their own data (`fetch('/api…')` and direct
Supabase queries), keep their own state in many `useState` calls, and render their own UI.** There is no
separate data layer or container/presenter split, and shared UI is only ~2 % of the code.

---

## 1. Ticket detail page

**File:** [`app/tickets/[ticketId]/page.tsx`](../../../app/tickets/%5BticketId%5D/page.tsx) → `TicketDetailContent` (lines 173 onward)

**Current responsibility (VERIFIED):** one component of ~4,850 lines does all of this:

| Concern | Where (line) |
|---|---|
| Auth check and redirect to `/login` | 353–365 |
| Realtime subscription (tickets, comments, activity) | 368–406 |
| Main ticket query, *directly against Supabase from the browser*, with joins | 414–445 |
| Rewrites the address bar to the ticket number | 452–456 |
| 7 secondary loads in parallel (activities, comments, escalations, materials, assets, procurement users, resolvers) + features + people roles | 459–520 |
| Comments, mentions | 531, 1420 |
| Material requests (create/delete/act/mark delivered) | 548, 580, 1202, 1222 |
| AI reclassification / override | 630, 652 |
| Status machine: change, complete, validate, claim, reassign | 977–1200 |
| Edit, photo/video upload with compression, delete photo, delete ticket | 1251–1548 |
| All JSX for all of the above | ~1,560 → end |

**Why it's a problem (VERIFIED):**
* 61 `useState` in one scope. Every keystroke in the comment box (`handleCommentChange`, line 531)
  re-renders the whole 3,500-line JSX tree. (Whether that is *noticeable* is UNKNOWN without profiling.)
* 20 Supabase queries + 23 `fetch` calls live inside UI handlers, so the business rules (who may claim,
  validate or reassign) can only be tested by rendering the whole page. There is no test for this page
  ([09](09_COMPONENT_TESTABILITY_AUDIT.md)).
* The address-bar rewrite (line 455) and the UUID guard (line 154/166) contradict each other. This causes
  bug **R-01**: [11](11_REACT_FINDINGS_AND_PRIORITIES.md#r-01).

**Dependency impact:** ticketing is the core product flow. MST, staff, tenant, admin and procurement users
all land on this page.

**Suggested direction:** extract pure functions first (permission rules, status transitions), then
`useTicket(ticketId)` for loading and realtime, then panels (Comments, Materials, Media, Timeline). Do
it one panel at a time behind the same props.

**Regression risk:** HIGH. There are no tests, and many user roles share this page. Write characterization tests
(per-role render plus each status action) *before* any split.

---

## 2. Role dashboards as "god containers"

**File:** [`frontend/components/dashboard/OrgAdminDashboard.tsx`](../../../frontend/components/dashboard/OrgAdminDashboard.tsx)

**Current responsibility (VERIFIED):**
* `OrgAdminDashboard` (line 181) owns **77 `useState`**. It queries `organization_memberships`, `organizations`,
  `properties`, `property_features`, `property_memberships` and `users` directly (lines 522–910).
* The same file also declares 8 more components: `PropertiesTab` (1812), `UsersTab` (2117),
  `PropertyModal` (2211), `UserModal` (2409), `RevenueTab` (2606), `VisitorsTab` (2818),
  `SuperTenantOrgTab` (3157) and `PropertySelectorPill` (3380). **Four of them take `props: any`**
  (`PropertiesTab`, `UsersTab`, `PropertyModal`, `UserModal`).
* `RevenueTab` and `VisitorsTab` fetch their own data (`vendors`, `/api/vms/...`) even though they are
  declared inside the dashboard file.

**What is done well (VERIFIED):** 40 tabs load lazily via `next/dynamic`. `UnifiedDashboard.tsx` lines
32–44 also lazy-load every role dashboard, so users don't download other roles' dashboards.

**Why it's a problem:**
* `MasterAdminDashboard` shares 282 identical lines with it and `PropertyAdminDashboard` shares 181
  (VERIFIED, by line comparison). A fix in one copy doesn't reach the others (INFERENCE, but the
  duplication itself is verified).
* `any` props mean renaming a field in the parent won't fail the type-check
  ([08](08_REACT_TYPESCRIPT_AUDIT.md)).

**Direction:** move the in-file sub-components to their own files with typed props first. That's
low risk and mechanical. Shared property and user lists come next ([06 §3](06_DATA_FETCHING_AUDIT.md#3-the-same-data-fetched-in-many-places-verified)).

**Regression risk:** MEDIUM. `tests/org-dashboard-tabs.test.mjs` exists, but it reads source text and
checks tab wiring. It doesn't test behaviour.

---

## 3. Database queries inside visual components (VERIFIED)

* **82 TSX files** run `supabase.from('<table>')` in the browser, 282 queries in total. The most-queried tables:
  `properties` 49, `organization_memberships` 27, `tickets` 25, `property_memberships` 24, `users` 21.
* At the same time, **988** `fetch('/api…')` calls go through server routes.
* So **two data paths exist for the same tables.** The ticket page reads `tickets` directly
  (line 414) but reads other people's roles through `/api/tickets/[id]/people-roles`, because RLS hides
  those rows (comment at line 490). Which path to use is decided per call site, by whoever wrote it.

**Why it matters:** the rules about who can see what are split between RLS (browser queries) and API route
code (fetch). That makes the boundary hard to reason about. Security impact is UNKNOWN: it depends on the
RLS policies, which are outside this React audit.

---

## 4. Client components importing "backend" code (VERIFIED)

The `frontend/` vs `backend/` folders are naming only. Client files import from `@/backend/...`, for example:

| Client file | Imports |
|---|---|
| `frontend/components/users/UserManagementTable.tsx` | `backend/services/userService`, `backend/services/authService` |
| `frontend/components/crm/PerformanceMarketingDashboard.tsx` | `backend/services/campaignAiEngine` |
| `frontend/components/crm/LeadsTable.tsx`, `LeadForm.tsx`, `LeadDetailDrawer.tsx` | `backend/lib/crm/seatRequirement` |
| `frontend/components/admin/HrWorkflowSettings.tsx` | `backend/lib/candidates/org-workflow` |

Most of these are pure helpers and safe to share. The risk is that someone later adds a server-only
import to one of these modules (POTENTIAL). No client file reads non-`NEXT_PUBLIC_` env vars (VERIFIED).

---

## 5. Global context seeded with mock data (VERIFIED)

[`frontend/context/GlobalContext.tsx`](../../../frontend/context/GlobalContext.tsx) line 5 imports
`MOCK_ORG, MOCK_PROPERTIES` from `backend/lib/mock-data`. Line 22 makes `MOCK_ORG` the **default organization**.
The provider wraps the entire app (`app/layout.tsx:172`). Its only consumer is `layout/ContextBar.tsx`.

**Impact:** the context bar's starting state is fake data. Whether real users ever see it is UNKNOWN; it
depends on how quickly `ContextBar` overwrites it. **Direction:** either feed it real data or remove it.
It's 112 lines with one consumer.

---

## 6. Other patterns

| Pattern | Evidence | Label |
|---|---|---|
| Components declared inside other big files | `OrgAdminDashboard.tsx` declares 9 components; ticket page declares 2 | VERIFIED |
| Repeated conditional role rendering | Every role dashboard re-derives role and property from `useAuth()` / `useAppSession()` (96 `useAuth` consumers) | VERIFIED count; duplication of logic is INFERENCE |
| Prop drilling | The `properties` array passed through dashboard → tab → modal (`PropertiesTab`, `UserModal` take `allProperties`) | VERIFIED, moderate depth (2–3 levels). Not severe |
| Route coupling | Feature components call `useParams()` / `useRouter()` directly (e.g. `TicketsView` writes the URL itself at lines ~585–612), so they can't be reused on another route without changes | VERIFIED |
| Test or demo pages in the production route tree | `app/loader-test`, `app/simple-test`, `app/test-loader`, `app/design-lab`, `app/cc-preview` | VERIFIED |
