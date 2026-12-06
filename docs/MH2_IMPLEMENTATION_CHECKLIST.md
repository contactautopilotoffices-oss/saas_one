# MH2 onboarding implementation checklist

The candidate starts in Recruitment. Accepting the LOI sends the handoff to MH2. HR can also enter a direct hire or rehire. After joining, the employee uses their linked company account for induction, policies, training, feedback and the released letter. HR can follow the whole case under **Onboarding** in the People menu.

The checklist follows the *Autopilot HRMS Phase 1 Workflow and FRD*, sections 2.3–2.4 and 5.1–5.5, and the *Recruitment Module – Workflow & Build Specification*, stages 7–9. The existing salary discussion and external HR approval remain in Recruitment. The actual joining date determines the employee’s effective date and the starting payroll period. The signed appointment letter is a separate document from the accepted LOI.

## Workflow coverage

- [x] **Steps 1–4. Open a case.** Validate the handoff and tell the recruiter which fields need correction. A held intake has no active onboarding case. Check repeat offer references, then check mobile, personal email and name plus date of birth. HR Operations resolves potential matches and links rehires. Admission assigns the location HR Executive, sets the planned date and queues the owner notification.
- [x] **Steps 5–8. Collect documents.** Send the candidate a private, expiring checklist link at their personal email address. Send the manager a separate welcome message. The candidate uploads against each line, sees rejection reasons and can replace a file. HR Operations verifies each mandatory item. Reminders and escalation follow the configured timetable. Signing can be done on paper and returned as a photo or scan.
- [x] **Steps 9–12. Verify the background.** Completion of mandatory documents opens a verification record and queues the partner and HR notices. HR Operations attaches the report. A discrepancy or an unable-to-verify result holds joining until the HR Head and department head agree on the outcome. Withdrawal records the reason, updates Recruitment and reopens the requisition.
- [x] **Steps 13–15. Reconfirm joining.** Request a candidate response before the planned date. A proposed delay goes to HR Operations and the department head. Retain both dates and inform the manager, IT and Admin. HR Operations can declare a no-show with a reason after the configured window. Recruitment retains the candidate and reopens the vacancy.
- [x] **Steps 16–18. Record actual joining.** HR Operations confirms the actual date once. The transaction creates one employee record, one code and one payroll joiner. A rehire receives a new code linked to the earlier record. Employment type controls provident-fund eligibility. Overrides require the HR Head and a reason. IT and Admin receive separate, due-dated requests with acknowledgement, retry and escalation.
- [x] **Steps 19–24. Complete induction.** Schedule HR and department induction, record completion or a reasoned reschedule, and escalate overdue tasks. Assign a buddy by location or department. Issue versioned policies and training resources. The employee acknowledges policies, completes training and gives day-30 feedback. The manager records 7-, 30- and 60-day check-ins and flags concerns for HR.
- [x] **Steps 25–28. Review probation.** Calculate the period from actual joining and the applicable grade or employment-type rule. Route the manager’s recommendation to the department head and then the HR Head. Keep comments, changes and timestamps. A missed deadline records the configured default, flags it on the onboarding dashboard and alerts the HR Head and Director. A default remains distinguishable from a human approval.
- [x] **Steps 29–34. Release the outcome and close.** Generate the confirmation or extension draft, identify unresolved placeholders and let HR Operations release the letter. Employees can retrieve the released PDF. An extension preserves the old date and schedules the next review. Separation transfers the reason, employee and agreed last day to a linked exit case with retry protection. Mandatory tasks, acknowledgements, training and payroll readiness guard normal closure. The HR Head can reopen a case with a reason under its original reference.

[Lifecycle integration tests](../tests/candidates/mh2-lifecycle.test.ts) · [HR and employee browser journey](../tests/candidates/mh2-workspace.browser.test.ts) · [Workflow migration](../supabase/migrations/20261206000005_mh2_onboarding_workflow.sql)

## Document collection and access

| Checklist item | On-roll | Intern | Contract |
| --- | --- | --- | --- |
| Photograph, identity and address proof, PAN, bank proof, signed appointment letter | Required | Required | Required |
| Educational certificates | Required | Required | Optional |
| Previous employer’s relieving letter | Required unless waived | Inapplicable | Optional |
| Last three salary slips | Required | Inapplicable | Optional |
| Provident-fund member details | Required | Inapplicable | As applicable |
| Medical or fitness certificate | Per HR configuration | Per HR configuration | Per HR configuration |

- [x] The HR Head can waive the relieving letter with a recorded reason. HR Operations can generate an appointment PDF from the configured template or supply an approved PDF. The employee’s signed return references the issued version. Replacement preserves the earlier submission.
- [x] The portal accepts PDF, JPEG and PNG up to 3 MB. It checks the file, candidate link, case and checklist item. The case records document decisions and authorized reads. PAN and bank numbers are encrypted, validated and masked on screen. Joining closes the candidate’s upload access.
- [x] Queue, search, detail and exports enforce organization, location and role on the server. Site Heads see their own site. Managers see their own joiners. Department heads see the verification outcome and aggregate feedback. Identifiable feedback is restricted to HR for review. IT and Admin have access to their assigned work.
- [x] HR Operations, the HR Head and Director have scoped access to salary and background reports. MH2 encrypts its salary fields, uploaded files, background reports and released payroll snapshots. Salary reads and payroll exports record the actor. Export has its own permission and records the row count. Dated delegation records who acted and on whose behalf.
- [x] Candidate and staff browser journeys cover desktop layouts and a phone-width candidate upload and correction. The portal has labelled controls, completion status and bilingual help. In-app notifications include contextual Hindi guidance.

[Document handling](../backend/lib/candidates/onboarding-documents.ts) · [Document collection and mail tests](../tests/candidates/onboarding.test.ts) · [Candidate browser test](../tests/candidates/onboarding-documents.browser.test.ts)

## Acceptance scenarios from section 5.5

| Local check | Observed result |
| --- | --- |
| [x] 1. Normal joiner | Acceptance, verified documents, clear background check and actual joining produce one employee, due-dated IT and asset requests, induction, manager check-ins and the correct payroll input. |
| [x] 2. Duplicate identity | A matching former employee’s mobile holds the handoff for an HR decision. No second case or code is allocated while held. |
| [x] 3. Verification discrepancy | Both the HR Head and department head must decide. Withdrawal reopens the vacancy and alerts the required recipients. |
| [x] 4. No-show | An early declaration is blocked. A valid declaration preserves the reason, updates the candidate and reopens the vacancy. |
| [x] 5. Delayed joining | Approval preserves the original and revised dates and informs IT and Admin. Actual joining starts the probation clock. |
| [x] 6. Probation default | A missed decision is flagged, appears in the onboarding dashboard data, and queues notices to the HR Head and Director. MH8 can consume these figures when the wider analytics module is built. |
| [x] 7. Salary access | The reporting manager cannot read the joiner’s salary or use the salary export. Authorized operations can read the encrypted record, and the read is logged. |
| [x] 8. Location access | A Bangalore-only user cannot retrieve Mumbai or another organization’s cases. Search and permitted export respect the same boundary. |
| [x] 9. Audit integrity | The HR Head receives HTTP 403 for edit and delete attempts on a probation decision. Both attempts record the actor and operation, and the original decision survives. A direct database deletion also leaves denial evidence. |
| [x] 10. IT outage | A forced notification failure leaves joining committed. HR receives the overdue alert. Recovery delivers the original request without duplicating the ticket. |

[Acceptance and exception tests](../tests/candidates/mh2-lifecycle.test.ts) · [Location, search and dashboard tests](../tests/candidates/mh2-cohort.test.ts)

## Additional verification

- [x] The full Next.js production build and TypeScript check passed with synthetic settings. The built server served the public upload page and asset, validated the staff API, and redirected a signed-out user to login. The onboarding route’s deployment manifest includes the Chromium binaries for PDFs. New workflow files passed ESLint, and the repository SQL lint passed. The isolated build logged an existing PDF-parser warning and missing Firebase credentials for CRM.
- [x] The browser journey uses the application’s HTTP handlers and a synthetic database. HR corrects an intake, the candidate submits documents, HR verifies and confirms joining, staff complete their tasks, and the employee opens and downloads the released letter. Chrome and Edge both returned a PDF with the expected content type and file signature.
- [x] Separate PostgreSQL sessions race to admit one offer and confirm the same actual joining date. The database retains one employee, payroll row and IT ticket. A dump of the local synthetic database restores with matching employee code, date and audit data.
- [x] With 500 employees across two locations, 24 months and 12,000 audit entries, local search took 1.27 seconds and the dashboard took 0.37 seconds. The FRD targets are three and five seconds, respectively. Production latency requires measurement on the hosted environment.
- [x] Existing Recruitment approval, hiring, joining-date and browser regression tests pass. HR can bring an in-flight legacy case into the new workflow while preserving its reference and issued appointment document.
- [x] Salary data in MH2 and the released payroll snapshot round-trip through encryption. A repeat export returns the same saved input. A missing payroll calendar holds the entry. Backdated joining retains the actual date and can generate arrears in the applicable open period.

[Concurrent joining and restore](../tests/candidates/mh2-concurrency.test.ts) · [Recruitment browser regressions](../tests/candidates/recruitment-workspace.browser.test.mjs) · [Joining screens](../tests/candidates/page-six-joining.browser.test.mjs)

## Before onboarding real employees

These items need company configuration or evidence from the deployment. The local acceptance tests use synthetic employees, a test mail sender and a test Vault key.

- [ ] **Deployment owner.** Apply migration `20261206000005` after `000004` and deploy the matching application. Verify Supabase Vault and pgcrypto, the persistent server-only 32-byte base64 `MH2_DOCUMENT_KEY`, HTTPS portal URL, company sender and `CRON_SECRET`. The existing onboarding job runs every 15 minutes. Prove key recovery and a staging backup restore before collecting documents.
- [ ] **HR Head and HR Operations.** Approve the letters, medical checklist, waiver grounds, probation periods and default, no-show and escalation windows, site and department owners, buddy arrangements, versioned policy and training resources, and export rights. Confirm the background verification partner and IT/Admin recipients. Verify employee login linking through User Management.
- [ ] **Payroll owner and vendor.** Populate the cut-off calendar and confirm that the monthly joiner file matches the vendor’s agreed layout. Payroll calculation stays with the vendor under FRD section 2.4.
- [ ] **HR Head with department-head representation.** Run the ten acceptance scenarios on staging and sign off. Verify welcome and correction emails, partner delivery, physical phone and Safari usability, hosted performance, and the cutover for existing cases. Check the sender’s delivery log when reconciling retries. A provider that accepts a message before its acknowledgement is lost can deliver a repeated email. Confirm India residency, retention, recovery objectives and access handling with the deployment and compliance owners.

[Migration to apply](../supabase/migrations/20261206000005_mh2_onboarding_workflow.sql) · [Scheduled job](../app/api/cron/onboarding-documents/route.ts)
