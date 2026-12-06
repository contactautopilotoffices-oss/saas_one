# MH2 onboarding implementation checklist

The first deliverable is a complete pre-joining journey: an accepted offer reaches HR once, the candidate receives a private checklist, and HR can verify each document. The employee record starts on the actual joining date. Full MH2 continues through induction and the probation outcome.

**Baseline for review:** HRMS Phase 1 Workflow and FRD v1.0, §§2.3, 4, 5, 12–16; Recruitment Module – Workflow & Build Specification, stages 7–9 and acceptance scenarios 13–19; repository at `cb2905fd`. HR's existing candidate approval and salary-discussion stages are explicit product constraints. Keep this checklist on the branch. Tick an item after verifying its behavior through the relevant entry point, and add the test or review evidence beside it. Open boxes mean unverified, including where some code already exists.

## Where implementation starts

### Implemented on the branch

- [x] LOI acceptance is the Recruitment → MH2 handoff. Salary discussion and approval keep their existing behavior. Acceptance prepares a pre-joining case before the planned start date using the existing retry path. An existing preparation case keeps its identity and checklist. Salary-only candidates no longer appear in the MH2 intake. Evidence: [database integration test](../tests/candidates/onboarding.test.ts).
- [x] HR Operations supplies the actual joining date on activation. Activation and the joiner input for payroll commit together. Repeating the same confirmation is safe; a different date on a confirmed case requires review. Payroll uses the confirmed date even when the planned date is in another month. Existing activations without a confirmed date remain historical records; no dates are guessed. Evidence: [payroll and pre-joining migration](../supabase/migrations/20261206000003_mh2_prejoining_and_payroll.sql) and the database integration test above.
- [x] Renumbered the unpublished activation guard to version `20261206000002`. The incoming Recruitment migration keeps its original version.
- [x] Verified the joining confirmation dialog on desktop and phone widths with a required, labelled actual-date field. The local [browser test](../tests/candidates/recruitment-workspace.browser.test.mjs) covers the HR interface; the database integration test separately verifies the write, permission checks and replays.

- [x] Finalizing a new checklist with documents queues a welcome email to the candidate’s personal address. The private link opens without a company login. The local mail test uses a fake sender and covers retry after failure, two reminders spaced 24 hours apart, expiry and a changed email address. Existing finalized cases keep their previous workflow. [Database and mail tests](../tests/candidates/onboarding.test.ts)
- [x] A candidate can download an HR-supplied appointment PDF, sign it on paper and upload a PDF, JPEG or PNG up to 3 MB. The signed submission references the issued version. A rejection records the reason and queues a correction email. Resubmission keeps previous files. Activation, cancellation and removal close candidate access to the pre-joining portal. [File handling](../backend/lib/candidates/onboarding-documents.ts) and [candidate browser test](../tests/candidates/onboarding-documents.browser.test.ts)
- [x] HR Operations can review a submission at an assigned property. The HR Head can read files across their organization. File reads are logged. Tests exercise a missing location assignment, another organization and a successful scoped review. The wider onboarding queue still needs its own location restrictions. [Database migration](../supabase/migrations/20261206000004_mh2_document_collection.sql)

**Still open before live use.** Validate the §2.3 handoff, resolve duplicate and rehire matches, assign the location owner, enforce the company's checklist rules and complete the reporting-manager welcome copy and HR Executive escalation. The later workflow and release checks below are also open. The payroll ledger records actual joining. Payroll cut-off, arrears, reconciliation and vendor delivery are outstanding.

**Staging setup for document collection.** Apply the branch migrations. Configure a persistent, backed-up, server-only `MH2_DOCUMENT_KEY` containing 32 random bytes in base64, the HTTPS `NEXT_PUBLIC_APP_URL` or `APP_URL`, the company sender, and the existing cron secret. Changing the key requires migrating existing ciphertext. The scheduled document-mail job runs every 15 minutes. Configure active HR Operations property memberships. Recruitment location must uniquely match the property name or code. Confirm data retention, recovery, approved letter source and file types with HR before collecting real documents. The mail worker retries failed delivery. A provider success followed by a lost acknowledgement can cause a repeated email.

| Existing path | Implementation impact |
| --- | --- |
| [Recruitment offer handling](../backend/lib/candidates/hiring.ts) | The candidate's explicit LOI acceptance already records an accepted offer. Use the agreed acceptance event to open pre-joining. Preserve salary negotiation, HR approvals, offer decline and weekly recruiter follow-ups. |
| [Onboarding API](../app/api/candidates/onboarding/route.ts), [case operations](../backend/lib/candidates/onboarding.ts), [HR screen](../frontend/components/candidates/OnboardingView.tsx) | The HR queue uses the existing case and checklist. The dedicated candidate portal handles uploads. HR downloads and decisions use server-side property and role checks. Restrict the wider queue by location before rollout. |
| [Salary-stage queue](../supabase/migrations/20261205000003_recruitment_salary_onboarding.sql), [employee profiles](../backend/lib/users/employeeProfile.ts) | Preserve existing case IDs, manual hires, guest profiles, accepted offers and links to employees. A salary-stage preparation row must not send a welcome email or activate an employee. Inventory legacy cases before backfill; importing existing cases must not email past candidates. |
| [Organization workflow](../backend/lib/candidates/org-workflow.ts) | Reuse verified manager and department-head assignments where applicable. Recruitment's notification recipients and approval permissions do not define who may read salary, identity documents or background reports in MH2. |
| [Onboarding integration test](../tests/candidates/onboarding.test.ts) | Extend the existing database-backed tests and browser coverage for candidate upload, HR review and restricted roles. |

## Build order and workflow coverage

Each numbered range below refers to steps in FRD §5.2. Verify the named actors, status, required reason, recipient and escalation in the corresponding source row as well as the outcome. Configuration values belong to their §4.1 owner.

- [ ] **1–4 · Open one case.** Accept a human-recorded offer acceptance, or an authorized manual direct hire/rehire. Validate the §2.3 identity, position, commercials, joining, requisition, source and history fields. Name the failing field to Recruitment and create no partial case. Ignore and log delivery repeats by organization and offer reference. Independently check mobile, then personal email, then name plus DOB against existing cases and previous employees. HR Operations resolves matches. Assign the location HR Executive and planned date, and notify the owner.
- [ ] **5–8 · Collect and review documents.** Send the employment-type checklist to the personal email and copy the reporting manager on the welcome communication without sharing the candidate's access link. Give the candidate a private, time-limited page with no company login. Show pending, received, verified and rejected items, the rejection reason and a replacement action. HR Operations reviews each item. Log configured reminders (initially 24 and 48 hours) and alert the HR Executive after the second. Revoke access at closure.
- [ ] **9–12 · Background verification.** Start once mandatory documents are verified. Notify the partner and HR. HR Operations attaches the report and records Clear, Discrepancy or Unable to verify. For either non-clear outcome, hold joining for a reasoned HR Head and HOD decision to proceed, proceed with conditions, or withdraw. Withdrawal closes the case, reopens the requisition and notifies Recruitment, the Director and HOD.
- [ ] **13–15 · Reconfirm, delay or declare a no-show.** Request reconfirmation seven days before joining. A date change requires HR Operations and HOD action, retains the original date and informs manager, IT and Admin. After the configured no-show window, HR Operations may close with a reason. Update Recruitment, reopen the requisition and inform HOD and Director.
- [ ] **16–18 · Confirm actual joining once.** Only HR Operations confirms the actual date. Write the employee master effective on that date, allocate the configured employee code once, and link confirmed rehires with a new code to the previous record. Apply employment-type statutory flags, including intern PF exclusion and audited HR Head overrides. A failed master write leaves the case pending and alerts HR Operations. Queue due-dated IT/access and asset tickets, record acknowledgements, retry failures, suppress duplicates and alert HR. Notify the manager, IT, Admin, Finance and assigned buddy as applicable.
- [ ] **19–24 · Induction and follow-up.** Schedule HR and department sessions by location/department, notify participants, and record completion or a reasoned reschedule. Escalate overdue sessions. Issue the applicable versioned policy pack and assign training. HR Executive assigns and notifies a buddy from the same location or department. Schedule configurable manager check-ins (7/30/60 days) and employee feedback at day 30. Record concerns and overdue check-ins for HR.
- [ ] **25–28 · Probation review.** Calculate from actual joining using grade/employment-type settings. Open at the configured lead time, remind the manager, record their recommendation, then HOD and HR Head decisions with reasons, time and escalation to Director. Explicitly flag a configured default separately from a human decision and report it to HR Head, Director and analytics. Resolve the default-outcome question below before enabling it.
- [ ] **29–34 · Letters, exit, closure and reopening.** Generate a draft confirmation or extension letter through MH3.6; block release on missing placeholders. HR Operations reviews and releases. An extension retains history and schedules the revised review. Separation hands reason, date and employee code to MH6 with retry and deduplication. Check mandatory acknowledgements/training before closure. Post the joiner to the correct payroll month, hold incomplete inputs, flag arrears and avoid duplicate entries. Update Recruitment once for filled/reopened positions. Only HR Head can reopen with a reason under the original case reference.

## Document requirements (FRD §5.4)

| Checklist item | On-roll | Intern | Contract |
| --- | --- | --- | --- |
| Photograph, identity/address proof, PAN, bank proof, signed appointment letter | Required | Required | Required |
| Educational certificates (at least highest qualification) | Required | Required | Optional |
| Previous employer's relieving letter | Required unless waived | Inapplicable | Optional |
| Last three salary slips | Required | Inapplicable | Optional |
| Provident fund member details | Required | Inapplicable | As applicable |
| Medical/fitness certificate | Per HR configuration | Per HR configuration | Per HR configuration |

- [x] Keep the HR-supplied appointment PDF and candidate's signed return as separate versions. Candidate download and resubmission are covered at desktop and mobile widths. The database test checks that a stale appointment version cannot be submitted as current.
- [ ] Connect the approved letter-generation template and obtain HR acceptance of photo/scan returns. Employment-type presets are available during setup. Enforce the approved employment type, medical requirement, waiver and conditional PF rules before release.
- [ ] Validate PAN format, mask identifiers on screen, encrypt the specified sensitive fields and log their reads. Enforce private file access at upload and retrieval. Validate file type and size, and prevent a failed replacement from destroying the last submitted version.

## Access and usability (FRD §§3.2, 4.2, 5.3)

- [ ] HR Executive and HR Operations see assigned locations in list, detail, search and permitted exports. HR Head and Director can view all locations in their organization. Site Head sees joiners at their site across departments without salary. Test direct access and two organizations as well as the screens.
- [ ] Only HR Operations, HR Head and Director can see offered CTC, breakup and the background report. HOD sees the verification outcome. Enforce these distinctions in server responses, files, exports and communications.
- [ ] HOD tracks inductions in their department; managers see check-ins for their own joiners; employees see their own forms. Feedback responses are HR-only with aggregates for HOD. The scoped probation review excludes salary. The HR Head/Director dashboard covers cohorts, risks, documents, verification, inductions, probation and defaults.
- [ ] Dated delegation expires and records delegator and actor. Enforce independent export permission (HR Operations and above) and audit user, time and row count. Audit document decisions, access grants, verification outcomes, date changes, approvals, letter releases and reopening. Denied audit modifications must themselves leave evidence.
- [ ] Verify the candidate's upload, rejection and resubmission journey on mobile, with accessible labels, keyboard interaction and clear status/error feedback. Use plain employee-facing statuses and English/Hindi notifications and help. Check desktop Chrome/Edge/Safari and mobile Chrome/Safari as specified.

## Acceptance evidence (FRD §5.5)

- [ ] **1 · Normal joiner.** Prove verified documents, clear background check, actual-date employee code/master, IT and asset tickets, inductions, 7/30/60-day check-ins and the correct payroll month.
- [ ] **2 · Duplicate.** Match a past employee's mobile even when email differs. No second case/code pending HR's decision.
- [ ] **3 · Verification discrepancy.** Joining blocked until both required people decide. Verify withdrawal notifications and requisition reopening.
- [ ] **4 · No-show.** Human declaration after configured window closes with a reason and leaves the candidate searchable in Recruitment.
- [ ] **5 · Delayed joining.** Preserve original and revised dates, notify IT/Admin, and calculate probation from actual joining.
- [ ] **6 · Probation default.** Exercise the approved no-decision rule, distinguish default from human decision, notify HR Head/Director and expose the reporting flag.
- [ ] **7 · Salary restriction.** A manager opening their own joiner cannot obtain CTC or salary structure on screen or by export.
- [ ] **8 · Location restriction.** Bangalore-only HR sees Bangalore cases only across list, search and permitted exports.
- [ ] **9 · Audit integrity.** Highest application privilege cannot change/delete the probation audit entry. Demonstrate the denied attempt is recorded.
- [ ] **10 · IT outage.** Joining succeeds once, the request stays queued, HR is alerted and recovery produces one ticket.

## Decisions and release evidence

- [ ] **Recruitment documents.** Explicit acceptance of the HR-approved LOI starts MH2. Confirm the disposition of the separate final-offer PDF with HR before any removal. Preserve existing files and historic links.
- [ ] **HR configuration (§§4.1, 5.4, 16).** Record policy owners and values for checklists, relieving-letter waiver grounds/approver, medical certificate, timing and scope of delegation, review lead time, probation periods/default, no-show window, mandatory training and payroll cut-off. Distinguish FRD defaults from approved company policy. The FRD reserves probation decisions for people but also calls for an expiry default; agree what expiry does to employment status.
- [ ] **Downstream readiness (§§5.5, 12–14).** Agree handoff owners, retry/reconciliation and cutover for SF-1, IT/Admin, MH7, MH3.6, payroll, MH6 and Recruitment. Wave 1 can record pack issuance before MH7 is live. Issuance alone cannot prove acknowledgement. The agreed payroll effective date is the actual joining date, recorded at joining confirmation.
- [ ] **Staging and rollout.** Exercise existing approvals, salary, direct hires, in-flight and historic cases alongside the new route. Prove concurrent acceptance/joining, retry and rollback using synthetic data. Reconcile the master and reporting lines with HR/HOD and Qandle before switching authority. Agree rollback, configured sender, delivery monitoring and the owner of failed handoffs.
- [ ] **Production evidence (§4.2).** Confirm India residency, lawful basis and retention by record type with HR/compliance, employee data-request handling, daily backups/tested restore, recovery objectives and working-hours availability target. Measure searches under 3 seconds and dashboard under 5 seconds with at least 500 employees/two years of fixtures. Collect HR Head sign-off with HOD representation against the ten scenarios (§15).
