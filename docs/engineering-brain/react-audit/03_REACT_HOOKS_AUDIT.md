# 03 — React hooks audit

[← 02 Architecture](02_COMPONENT_ARCHITECTURE.md) · [Summary](00_REACT_AUDIT_SUMMARY.md) · Next: [04 State →](04_STATE_MANAGEMENT_AUDIT.md)

## 0. Hook usage counts (VERIFIED, TSX in `app/` + `frontend/`)

| Hook | Calls | Files |
|---|---:|---:|
| `useState` | 6,227 | 663 |
| `useEffect` | 1,171 | 553 |
| `useMemo` | 511 | 201 |
| `useCallback` | 429 | 201 |
| `useContext` (direct) | 16 | 11 |
| `useReducer` | **1** | 1 |
| Custom hooks in `frontend/hooks/` | 10 files | — |

**Reading:** state is almost entirely `useState`. The ratio is about **5 `useState` per `useEffect`**, and there's
only one `useReducer` in the codebase. Components with 40–77 independent `useState` calls (see
[01 §4](01_COMPONENT_INVENTORY.md#4-components-over-1000-lines-verified-all-63)) hold related state, such as
"loading + data + error" or "filter A + filter B + URL", in separate variables that have to be kept in sync by
hand. That's where several of the bugs below come from.

ESLint (`npx eslint .`, run 11 Dec 2026) results for hooks:
* `react-hooks/rules-of-hooks`: **80 errors in 3 app files** (+2 in vendored `public/` wasm glue). **Fixed on
  this branch** in commit `b7dc814b`, but **still present on `main`**.
* `react-hooks/exhaustive-deps`: **206 warnings**. Most-affected files: `HRTicketsContent.tsx` 9,
  `useCADReportData.ts` 5, `ProcurementRequestList.tsx` 5, `TicketsView.tsx` 5, `OrgAdminDashboard.tsx` 5.

A warning doesn't automatically mean a bug. Each case below was **read in source** and is labelled.

---

## 1. Rules of Hooks violations: VERIFIED, fixed on this branch only

| File | Code before the fix | Runtime behaviour |
|---|---|---|
| `frontend/components/procurement/payment-urgency/NewTaskModal.tsx` | `if (!isOpen) return null;` came before 10 `useState` | The parent (`PaymentUrgencyTrackerTab.tsx:345`) always renders it. Going from `isOpen=false` to `true` changes the hook count, so React throws *"Rendered more hooks than during the previous render"* |
| `.../payment-urgency/TaskDetailsModal.tsx` | `if (!isOpen \|\| !task) return null;` before 6 `useState` | Same crash when a task is opened |

> **Reachability correction (VERIFIED 12 Dec 2026):** nothing outside its own folder imports
> `PaymentUrgencyTrackerTab`, and it runs on `INITIAL_TEST_TASKS` mock data. So **users can't reach the two
> payment-urgency modals today**: the bug was real code, but it was in an unused prototype. The earlier
> structural audit described it as a live crash; that was an overstatement. The **ticket page** fix is the one
> with user impact.
| `app/tickets/[ticketId]/page.tsx` | `router.replace("/"); return null;` before 64 hooks | Navigation as a side effect during render; hook order can change between renders |

Fix used: a wrapper component that returns early, with the hooks in an inner component. For the ticket
page, the redirect moved into `useEffect`. **Action: merge `b7dc814b` to `main`.**

---

## 2. Stale closure: ticket list refetches with old filters (VERIFIED, HIGH)

**File:** [`frontend/components/dashboard/TicketsView.tsx`](../../../frontend/components/dashboard/TicketsView.tsx) lines 826–852

```tsx
useEffect(() => {
    const handleCreated = (e: any) => {
        ...
        invalidateCache('tickets-');
        fetchTickets(0);          // ← fetchTickets from the render this effect ran in
        fetchFilterOptions();
    };
    window.addEventListener('ticket-created', handleCreated);
    ...
}, [invalidateCache]);            // invalidateCache is stable → effect runs once
```

`fetchTickets` (line 710) is a plain function that reads `selectedStatuses`, `categoryFilter`, `searchQuery`
and the other filters through `buildUrl` (line 672). `invalidateCache` comes from `DataCacheContext` and is memoized
on `user.id` only, so this effect runs **once** and `handleCreated` keeps the **first render's**
`fetchTickets`.

**Runtime behaviour:** a user filters the list (say, "In progress" + "Plumbing"), then creates a ticket.
The list reloads using the **initial** filters, while the filter controls still show the new ones. The list and the
controls disagree until the user changes a filter again.
**Fix direction:** keep the latest `fetchTickets` in a ref, or add the filters to the dependencies.
**Test:** apply a filter, dispatch `ticket-created`, then assert the request URL contains the filter.

---

## 3. Missing dependency: floor filter not written to the URL (VERIFIED, MEDIUM)

**Same file**, lines ~585–612. The URL-sync effect calls `setOrDelete('floor', floorFilter, 'all')`, but its
dependency array (line 612) lists every filter **except `floorFilter`**. ESLint flags it too.

**Runtime behaviour:** changing *only* the floor filter doesn't update the URL. Copying the link or going
back and forward loses the floor filter. It catches up as soon as any other filter changes.

---

## 4. Cache context drives effects in other components (VERIFIED, MEDIUM)

**Root cause:** [`frontend/context/DataCacheContext.tsx`](../../../frontend/context/DataCacheContext.tsx) lines 65–73 and 143–145:

```tsx
const getCachedData = useCallback((key) => { ... cache[userKey] ... }, [cache, getUserKey]);
...
<DataCacheContext.Provider value={{ getCachedData, setCachedData, invalidateCache }}>
```

Any `setCachedData` call, from any of the **31** consumers, replaces `cache`. That gives `getCachedData` a new
identity and the provider a new `value` object, so **every consumer re-renders**, and any hook that
lists `getCachedData` as a dependency runs again.

Consequence in [`frontend/components/diesel/DieselAnalyticsDashboard.tsx`](../../../frontend/components/diesel/DieselAnalyticsDashboard.tsx):
* `fetchData` is a `useCallback` that depends on `getCachedData` (line 241).
* `useEffect(() => fetchData(), [fetchData])` (243–246) **runs again**. It hits the fresh cache and returns
  early (`CACHE_FRESH_MS = 60_000`, line 54), but it still calls 4 `setState`s again.
* The realtime effect `[propertyId, supabase, fetchData]` (250–268) **unsubscribes and re-subscribes the
  `diesel-readings-<property>` Supabase channel** each time. Diesel's own `setCachedData` after every load
  triggers this, and so does any other tab writing to the cache.

`TicketFlowMap.tsx:137–146` has the same dependency (`[cacheKey, getCachedData]`). It re-applies cached data,
which is harmless but wasted work.

**No infinite loop** (VERIFIED: the freshness check stops it). The extra work is real; how much it costs in
practice is UNKNOWN without profiling. Live updates missed during a resubscribe gap are POTENTIAL.

---

## 5. Ticket page: realtime callback captures stale state (VERIFIED code, LOW impact)

`app/tickets/[ticketId]/page.tsx` 353–407: the effect depends on `[ticketId]` only. Its realtime callback
`() => fetchTicketDetails(userId, true)` (line 378) captures `userId` from the first render, where it is `null`,
because `setUserId` runs later in the same effect. The second argument `true` skips the role check, which is the
only use of `userId`, so **current impact is low**. The pattern is fragile: if anyone later uses
`currentUserId` for something else, it silently gets `null`.

---

## 6. Race conditions and obsolete async results

* **96** TSX files use `AbortController`, while **319** files call `fetch('/api')`. Many effects don't guard
  against a slow, outdated response overwriting a newer one (VERIFIED counts).
* Ticket page: if `ticketId` changes while the component stays mounted, an in-flight `fetchTicketDetails`
  for the old id isn't cancelled and can `setTicket` after the new one arrives (POTENTIAL. Next keeps the
  same page component when only a dynamic segment changes; this wasn't reproduced).
* Positive examples: `TicketFlowMap` keeps an `abortControllerRef`, and `HiringRequestsNavLink` uses a `live` flag.

---

## 7. Cleanup of listeners, intervals and channels

A heuristic flagged files where `addEventListener` appeared more often than `removeEventListener`, and
`.channel(` more often than `removeChannel`. **Every flagged file checked was a false positive**: the
cleanup was on one line (`HiringRequestsNavLink.tsx:44`) or ran in a loop (`NotificationBell.tsx:373/484`
removes all 5 channels). **No missing cleanup was verified.** One `setInterval` without `clearInterval` exists
in `frontend/utils/rate-limiter.ts`. It's a module-level utility, not a component, so it's informational only.

---

## 8. Memoization

* `useMemo` 511 and `useCallback` 429. That's not excessive for this size. **No case of harmful memoization was
  found**, and per the brief, none is recommended at random.
* The one place memoization would matter is the cache context value (§4): it's the shared context that
  31 consumers depend on.
* `useMemo` with a missing dependency: `TicketsView.tsx:987` (`priorityOrder`). It's a constant declared in the
  component, so this is **not a bug** (VERIFIED), just lint noise.

## 9. Custom hooks

`frontend/hooks/` has 10 hooks (1,000 lines in total). Data hooks: `useAppSession` (6 users), `useTicketMedia`,
`useRequisitionDraft` (has a test: `tests/requisition-drafts-hook.test.mjs`), `usePropertyStockSource`.
**Reuse is low:** 553 files write their own `useEffect` + `fetch` + `useState(loading)` instead
(INFERENCE from counts; the pattern repeats in the files read).
