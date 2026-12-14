# MH6 exit and offboarding checklist

Employees open **People → Exit Management → Submit my resignation** in their own login. They enter their intended last working day and a reason. The case appears immediately for their reporting manager, department head and HR Operations. HR can also record an approved separation or contract end. Existing Qandle-style cases remain in **Historical exits**.

This checklist follows the Autopilot HRMS Phase 1 Workflow and FRD, §§9.1–9.5, the external handoffs in §2.4 and the company decisions in §16. Implementation and live rollout have separate checks below.

## Implementation against the 26 steps

| FRD steps | Implemented behavior |
| --- | --- |
| [x] 1–3 · Intake | Employee-bound submission, one open case per employee, role notifications, appointment and grade notice calculation, proposed date and basis, written acknowledgement and overdue reminder. Probation separation links directly from MH2. Approved performance and disciplinary outcomes have a durable inbox and a manual HR entry with a source reference. |
| [x] 4–5 · Notice and confirmation | HR Operations requests a waiver, shortfall or buyout. HOD and HR Head decide in sequence. Above the company waiver threshold the Director also decides. HOD can see the financial effect. HR Operations confirms the last day and the statutory clock starts from that date. |
| [x] 6–8 · Clearance and handover | Location and department determine the clearance lines, their owners, due dates and mandatory flags. Department-specific entries override site defaults. Assigned assets come from the asset register and its custody records. Employee or manager records responsibilities, open items, documents and recipients. The manager signs off. |
| [x] 9–13 · Interview, overdue clearance, IT and assets | An HR Executive at the assigned site records the coded reason, themes and private notes. Owners clear or hold lines and record amounts. Overdue lines escalate to the owner, HOD and Director. HOD schedules access removal, IT confirms and HR Operations receives overdue alerts. Early removal for disciplinary or abandonment cases requires HR Head approval. Unreturned assets carry their recorded recovery value. |
| [x] 14–17 · Settlement | HR Operations records attendance from an approved CSV or certified total, leave balance, salary and source reference. Grade rules determine encashment, including Basic Salary below Assistant Manager. Mandatory clearances gate generation and release. The payroll vendor receives the released CSV and clearance sign-offs. Finance records payment and reference. Subsequent releases preserve the original and identify the delta. Zero adjustments generate no new payment instruction. |
| [x] 18 · Documents | Reusable acknowledgement, relieving and experience drafts use HR-approved templates. A missing template field is named. HR Operations releases the final letters after clearance and payment. Employees can download and acknowledge released letters. Finance can upload PDF payslips. |
| [x] 19–23 · Exceptions | Before the last day, employees can request withdrawal. The manager can recommend, and HOD and HR Head decide after reviewing the replacement requisition. Approval cancels pending work and revocation. HR Operations and HOD can revise the date and reset deadlines and IT timing. Abandonment requires the approved elapsed period and evidenced attempts. HR Head records the approved last working day separately from the first absence. HR can document an unreachable employee in this route. |
| [x] 24–26 · Closure and reopening | Closure requires handover, interview, clearances, IT confirmation, reconciled settlement and payment, final letters and reasoned rehire eligibility. The system marks the employee inactive, records alumni eligibility and opens or reopens the replacement requisition. Recruitment surfaces the prior exit on a matching application. HR Head and Director can reopen a dispute under the original reference. |
| [x] §9.3–9.4 · Access and retention | The former employee signs in to **My exit documents** for the approved period. They see only their own status, letters, clearance status and payslips. Financial exports and case actions are logged. HR retains records through the configured date and receives a disposition review after expiry. Open disputes stay available. |

## Acceptance checks from §9.5

| No. | Local verification |
| --- | --- |
| [x] 1 | An employee submits their resignation, HR confirms the date, the workflow reaches payment and closure, and the former employee downloads their letter. |
| [x] 2 | An open mandatory Finance clearance names the blocking line and leaves no partial settlement. |
| [x] 3 | An overdue clearance creates owner, HOD and Director notices and appears in the at-risk queue. |
| [x] 4 | Statutory alerts reach HR Operations at 50%, HR Head at 75% and the Director at 90%. The queue reports days remaining. |
| [x] 5 | An approved withdrawal closes the case, cancels pending clearance work and removes the scheduled revocation. |
| [x] 6 | A last-day extension moves the settlement deadline, clearance dates and approved IT schedule. |
| [x] 7 | The missing laptop’s register recovery value appears once in the settlement. |
| [x] 8 | A late return before release reverses recovery. HR must regenerate a stale draft. Finance receives a notice. |
| [x] 9 | HR Head cannot declare abandonment until the configured period and evidenced attempts are satisfied. |
| [x] 10 | The reporting manager sees handover and clearance status. Individual interviews and HR-coded reasons are restricted. |
| [x] 11 | HOD can review a waiver and its financial effect. Full settlement and exports require financial access. |
| [x] 12 | A second release preserves the original. A zero delta suppresses payment and a changed amount creates a separate Finance instruction. |

[Database scenarios](../tests/hr/mh6-flow.test.ts) · [Browser journey](../tests/hr/mh6-browser.test.ts) · [Actual MH2 separation](../tests/candidates/mh2-lifecycle.test.ts) · [Concurrent submissions and backup restore](../tests/candidates/mh2-concurrency.test.ts). Tests use synthetic identities, policy settings and payroll amounts.

## Release verification

- [x] Verified employee and HR actions in Chrome and Edge using synthetic logins, PostgreSQL data and real PDF rendering. The scheduled worker delivered the payroll file, signed clearance record and employee notifications to a test mailbox adapter. A second run produced no duplicate deliveries. Historical exits and Recruitment navigation have separate regression tests.
- [x] The production build succeeded. Both exit screens redirected signed-out users to login, the exit API returned 401 for an anonymous request, and the packaged PDF renderer included its Chromium binary. The existing resume parser emitted a bundler warning. CRM initialization used synthetic service settings.
- [ ] Apply [MH6 migration 000006](../supabase/migrations/20261206000006_mh6_exit_workflow.sql) after MH2 migration 000005 and the existing asset register migration. Deploy the matching application and scheduled worker together.
- [ ] HR Head and the compliance vendor approve the statutory settlement period. HR supplies grade rules, waiver threshold, contact-attempt policy, retention and access periods, named clearance and IT owners, reason codes, templates and a payroll mailbox. HR Operations verifies reporting lines, appointment terms and asset custody.
- [ ] Rehearse on staging with an employee login that remains usable after organization access is removed, the existing MH2 Vault setup, company mailbox, HTTPS portal address (`NEXT_PUBLIC_APP_URL` or `APP_URL`) and the minute-by-minute worker authenticated with `CRON_SECRET`. Confirm that the vendor receives and reconciles the files and IT closes its external account-removal tasks.
- [ ] Connect the producing MH4/MH5 modules to the approved-outcome inbox when those modules go live. Verify their actual providers and downstream analytics consumers. The MH6 receiving contract and retry path are exercised locally.
