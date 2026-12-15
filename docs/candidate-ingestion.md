# Candidate ingestion and enrichment

All sources use the existing shared candidate identity resolver. Valid email/phone matches reuse a candidate; conflicting identities stay in Candidates → Duplicate review. No profile, application, resume or source history is merged or deleted automatically.

## Importing data

1. Connect the standard tracker and Google Forms response workbook through Sheets → Connected trackers, or upload an Excel/CSV file.
2. Review the suggested column matches. Known header variants are matched directly; AI suggests other mappings. Remaining columns are preserved as searchable profile fields by default.
3. Review actual rows and proposed changes. Use **Review / correct details** to correct an exception in the full candidate form. This changes the import proposal, never the original workbook. Refresh an Excel preview after correcting a row, then approve it.
4. Approve the first import. New connections default to hourly sync, which starts only after this review; manual/daily schedules remain available. Existing connection schedules are preserved.

Repeated header blocks and repeated column names are supported. Empty repeated cells do not hide later answers; disagreeing values remain visible for review. Repeated candidate/role rows retain their original rows, values and notes while using one candidate profile and application within that tracker.

AI suggestions are cached and tied to the original row. Approval rechecks the file, mappings, corrections and current candidate data. A stale proposal must be refreshed. AI failure leaves deterministic cleaning and manual review available.

## Data rules

- Every non-empty original column is retained under **Information from all sources**. Structured additional fields are stored as JSON values, with source observations and history, and included in keyword lookup. Regular profile fields keep their existing filters. Contact and pay originals are not added to the semantic embedding text.
- Salary and notice values missing on one application can be supplied by another source through the candidate profile. A different value becomes a review item. HR can choose **Use source value** or **Keep current**; concurrent edits are rechecked.
- HR edits and explicitly cleared fields are protected. Empty incoming cells do not erase existing information. Unlocked skill/location lists can gain additional values.
- `23 K` is monthly ₹23,000 in a monthly take-home column. Annual pay/CTC is never divided into take-home salary. Salary ranges, upper limits, negotiability and `14+ years` retain their meaning. Bare decimal experience such as `1.6` needs review.
- Form account email is retained separately from the candidate's explicit email; it does not become an extra identity key automatically. Birth dates support years before 1990. Application timestamps and original declarations are preserved as source data; no consent-review workflow or Privacy tab is added.
- Sheet remarks, feedback and notes append to the candidate's existing Remarks history, with source context. Displayed source remarks reuse AI restructuring and preserve their original text. Repeat syncs do not repeat the same note from the same source. Hiring approvals and stage permissions are unchanged; scheduled imports never move pipeline stages or set hiring outcomes from spreadsheet text.

## Sheets upload: any layout, no setup (owner 2026-12-15)

- Fixed rules read the common columns, including internship forms: "Which department…" is the role, "Upload your Resume/CV" is the resume link, a "Rejected" / "Candidate status" column is HR's verdict (sets the status), "Course / Degree" is the education. A form with no separate email question uses its "Email address" as the candidate's email.
- Columns no rule knows are matched by `candidate_fix` (examples have emails and phone numbers masked). A model match never takes a field another column already fills. The answer is cached per layout (same column names in the same order).
- A column holding two facts ("Company / Designation", "45000 / 55000") can be split: the model names the separator and the field for each part, and the code cuts every cell (an LPA part meant for monthly take-home goes to annual CTC). HR can change the parts or stop the split in the preview.
- Every model match is tried on the rows before HR sees it. A match that makes most rows with a value in that column need review is dropped (the column stays a detail) and the preview says so.
- A workbook's tab with a real candidate header row is read before a tab without one, so a "Summary" tab first no longer hides the candidate list.
- Role spellings that differ only in capitals or spacing become one role.
- Role names: an answer equal to an open position takes its exact title; otherwise `candidate_fix` names it from the form's questions ("Marketing" in an internship form becomes "Marketing Intern"), accepted only when it is the answer plus at most two words or an open position sharing a word. HR can rename each role, or set one role for every row, in the preview. Roles with no open position are listed as a warning, not flagged per row.
- The preview returns its column matches and role names; approval sends them back, so approval never calls a model and imports exactly what the preview showed. What HR approves is remembered for the next sheet with the same layout (from the applied import review).
- The preview groups problems by kind across all rows. Rows with problems still import; fix a whole kind at once in the sheet's issues box.
- Candidates list → tick candidates → **Set role** changes the role sourced for on up to 500 at a time (`/api/candidates/bulk`, action `role`), each as an ordinary edit with history.

## Resumes and private Google files

Google Drive resume links are queued after profile import. The existing library stores and deduplicates their bytes, and the existing reader extracts their details. A linked file is checked against the expected candidate before attachment; contact/name conflicts remain for HR review. Wrong existing owners are never overwritten.

The profile shows stored resumes and import failures. **Retry import** retries a failed download. Parsing follows in the existing indexing cron. Source-link imports run every five minutes in bounded batches, so a large intake takes several runs.

For private files, use **Connect Google Drive for private files** in tracker setup, the profile's resume imports, or Recruitment Email → Integrations. This is a separate read-only connection using the existing Google client credentials and callback. Calendar grants are unchanged. The connected account must be able to read the workbook and uploaded resumes.

Drive downloads use the official [files.get / export APIs](https://developers.google.com/workspace/drive/api/guides/manage-downloads). Public links are attempted without credentials when no Drive connection is configured. Downloads have a 15 MB limit and restricted redirect hosts; a sign-in page is not imported as a resume. Unsupported links remain visible for manual attachment.

## Deploy and verify

Apply earlier pending migrations first, including provider connections (10) and shared candidate identity (12), then run:

`supabase/migrations/20261129000016_candidate_enrichment.sql`

It can be rerun safely. It backfills existing application facts, source columns and remarks without changing their originals, and widens the provider connection list for Google Drive. The read-only migration checker includes it.

Deploy the updated application and `vercel.json`. The new `/api/cron/candidate-source-resumes` uses the existing `CRON_SECRET`; tracker and indexing crons retain their roles. Enable the Google Drive API for the existing recruitment Google OAuth client and authorise an account with access to the files. No additional AI key is required: mapping/cleanup reuse `candidate_fix`, resume extraction uses `candidate_extract`, and remarks reuse the existing formatter.

The live source sheets and Drive permissions must be checked after deployment. Local tests use synthetic workbooks, an in-memory database and scripted models/provider responses; they do not import the user's live data.
