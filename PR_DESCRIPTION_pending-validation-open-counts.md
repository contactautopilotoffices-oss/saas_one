# fix(reports): stop counting pending-validation tickets as open

## Why

A ticket in `pending_validation` is **finished on our side** — the team has done the work and it is
only waiting for the tenant to sign it off. Most of the app already treats it that way
(`StaffDashboard`, `TenantDashboard`, `PropertyAdminDashboard` and `TicketCard` all count it as
completed; `TicketCard` even stops the SLA timer on it).

Several counters still lumped it in with open work, which overstated the live queue. On the
portfolio report this showed up as the **"open requests now"** KPI; on the per-property requests
report it showed up in the **tickets-by-category** bars, where the KPI tiles directly above already
counted pending validation on its own line.

## What changed

| File | Fix |
|---|---|
| `app/api/reports/property-overview/route.ts` | The **"open requests now"** KPI and the per-property `tickets_open_now` comparative excluded only closed/dead statuses. Added `TICKET_NOT_OPEN`; the report still reports `pending_validation` on its own line. |
| `app/api/reports/requests-report/route.ts` | The **tickets-by-category** chart put pending validation in its "open" bar while the KPI tiles above counted it separately. |
| `app/property/[propertyId]/reports/requests/page.tsx` | Same category split in the **Download Report PDF** and in the **Download Selected** export (two spots). |
| `backend/lib/assets/enrich.ts` | `open_tickets` per asset counted awaiting-validation tickets as open work against the asset — this feeds the asset health grade ("No open tickets against this asset"). |
| `frontend/components/dashboard/PropertyAdminDashboard.tsx` | The **urgent-open** KPI query excluded `resolved`/`closed`/`satisfied` but not `pending_validation`. |
| `backend/lib/aiLayer/server.ts`, `backend/lib/aiLayer/brain/server.ts` | "How many open tickets" counts and open-only ticket lists included them. |

The rule applied throughout: where a view has its own pending-validation bucket, the count stays
there; where there are only two buckets, it sits with closed.

## Deliberately left alone

- **Command Center** (`portfolio`, `TicketsWidget`, `HealthScoreCard`, council data pack) counts
  pending validation in its **"active"** figure, with a written rationale in the code — *"the work
  may be done, but the ticket is not, and somebody still owes it a decision."* It is labelled
  active, not open, and shows "Awaiting validation" on its own row.
- **SLA breach** counts still treat pending validation as live (a ticket can breach while awaiting
  sign-off).
- The scorecard's **closure rate** still counts only `resolved`/`closed`, so these tickets sit in
  neither bar. Changing that would redefine the metric, so it was left as is.
- `tickets-summary`, `usage-dashboard`, the WhatsApp daily report, `TicketsView` filters and the
  tenant/staff/MST dashboards already split it correctly — verified, no change needed.

## Testing

`npx tsc --noEmit` passes. ESLint on the changed files reports only pre-existing issues on
untouched lines. Not verified against live data — no dev server was run.

## Note for the reviewer

This branch is based directly on `main`. An earlier branch for the same fix,
`fix/pending-validation-not-counted-open`, was cut from `claude/checklist-ai-learning-loop` and so
carried an unrelated commit (`fad40d56`, the multi-select status/SLA filter dropdown) that conflicts
with `main` in `TicketsView.tsx`. That branch is superseded and can be deleted.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
