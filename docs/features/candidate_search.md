# Candidate Search

Owner request 2026-11-02. HR has ~3,000 candidate rows in Excel. They need to upload sheets, add / edit / delete
candidates in the portal, and search in plain English for the best top N (custom, max 30) for a role, with an
explanation per candidate. It is a tab in the **Tech console** for now (`frontend/components/dashboard/TechDashboard.tsx`).
Every HR login may use it: `hr`, `hr_head`, `hr_manager`, `hr_ops`, plus `org_super_admin`, `tech` and master admins
(`backend/lib/candidates/access.ts`).

## Decisions (owner, 2026-11-02)

| Question | Answer |
|---|---|
| Delete | Soft delete everywhere, restorable. **Superseded 2026-11-03:** permanent delete added (below) |
| Who can add / edit / delete | Every HR login |
| Re-uploading a sheet | Popup: **Replace** or **Merge** |
| "Same sheet" | Same file name, ignoring case and extension |
| Top N | Custom number, 1-30 |
| Salary columns | ₹ per month, in hand |
| `Role` column | The role the candidate was **sourced for** |

## Decisions (owner, 2026-11-03)

| Question | Answer |
|---|---|
| Permanent delete | Yes. Deleting a sheet asks **Move to deleted** (restorable) or **Delete permanently** (sheet + records + people left with no record) |
| Clear the database | Yes: **Clear all candidate data** (Sheets tab) erases every sheet, record, person, uploaded row and AI fix log of the organisation. Search history is kept |
| Who can permanently delete / clear all | Every HR login (same as every other action here) |
| "Delete all matching" on the Candidates tab | Moves to deleted (restorable); permanent removal only from Show deleted or Clear all |
| Too many flagged rows | Routine readings are **fixed automatically** and no longer counted; the rest gets an **AI fix** that runs on its own after every upload and saves its checked changes (owner 2026-12-16); only what it could not fix stays for HR |
| Embeddings | Chosen by the env var `EMBEDDING_PROVIDER`: **`gemini`** (default, free tier, `gemini-embedding-001`, key `GEMINI_API_KEY`) or `jina` (`jina-embeddings-v3`, key `JINA_API_KEY`, needs account credit). Both 768 dims. One provider at a time: no per-call fallback, because vectors of different models cannot be compared. (Owner 2026-11-03: Jina first, then back to Gemini when the Jina account had no balance; the background worker now hides Gemini's small free quota by pausing and continuing) |
| What HR sees while processing | Upload progress bar, then "Preparing NN%" per sheet. No "Index now", no indexing / rate-limit errors. Errors HR can fix (file type, size, no header row) are still shown in plain words |

Confirmation: permanent deletes need the typed word `DELETE`; Clear all needs `DELETE ALL` (checked by the server too).

## Decisions (owner, 2026-11-06): the filter panel

HR asked for Naukri-style filters (meeting with Roohi Idrishi, 5 Nov). Approved on a clickable mockup.

| Question | Answer |
|---|---|
| How search works | Keywords and filters change the list at once, straight from the database. AI is optional: it reads a job description into the filters, and ranks the current list when HR clicks **Rank with AI** |
| Compulsory keywords | Star a keyword. A record needs every starred keyword and at least one of the others. Exclude words leave records out |
| Filters live now | Keywords, exclude, location, experience (total or relevant), notice, salary (current or expected, lacs a year or ₹K a month), role, company, designation, status, sourced in |
| Resume filters (owner 2026-11-07, option A) | Education (UG / PG / PPG: any, specific, none; institute; type; degree year), industry, preferred location ("include candidates who would relocate", "change preferred location"), career break, defence background, "currently serving notice". Built and shown greyed out ("Available once resumes are added") until records hold that data; each switches on by itself once any record does. Data lives in migration `20261107000001` (its own view, `candidate_filter_records`); before it is applied the panel works without them |
| Gender, age, disability | Shown greyed out ("Needs HR and legal approval"). No column stores them: that data is not collected until HR / legal sign off |
| Blank fields | A filter hides a record blank on that field, and the page says how many, with a link to show them |
| Layout | Filters left of the list, sticky under the 64 px header, resizable (260-520 px), collapsible to a strip; a slide-over when the list would not fit beside them. Worked out from the space on the row, so the Tech console's collapsible sidebar counts |
| Sticky (owner 2026-11-07, fix B) | `<body>` has `overflow-x: hidden` app-wide, which stops `position: sticky` against the page. The Tech console therefore scrolls inside its own `<main id="main-scroll-container">` (the other consoles' pattern); the rest of the app is unchanged. The Escalation tab's drag now scrolls whatever really scrolls |
| Opening a candidate | A read-only panel first, so a click cannot change anything; **Edit details** opens the existing form |

Salary caution: the stored figure is monthly in hand, while Naukri's annual salary is usually CTC. "8 Lacs" here means about ₹66.7K in hand a month.

## Decisions (owner, 2026-11-07): resume files, phase 1

Meeting with Roohi Idrishi, 5 Nov: thousands of resumes sit in the Downloads folders of four laptops, and there is no
Excel of them. Phase 1 only gets the files into one place and builds the Excel from them; reading the resumes
(education, industry, skills) and matching them to candidates is phase 2.

| Question | Answer |
|---|---|
| How the files get off the laptops | A **Resumes** view in Candidate Search. Someone on each laptop picks the Downloads folder; the browser lists only PDF / Word files and pre-ticks the likely resumes; only ticked files leave the laptop. Nothing to install, the usual HR login. Rejected: a script per laptop (needs an upload token per machine, an auth change) and Claude on each laptop (varies per machine, and still needs a way in) |
| Which files are ticked | Downloaded between 1 January this year and today (the file's modified date on the laptop), a PDF / .doc / .docx, at most 15 MB, and not named like an invoice, ID proof or pay slip (`resume-pick.ts`). The dates can be changed; anything can be ticked or unticked |
| Where the files live | Supabase, private bucket `candidate-resumes`: any HR login can open them from the portal or the Excel, the server can read them in phase 2, and they are backed up. **Download all (ZIP)** gives a local copy whenever wanted. Check the Supabase plan's storage (free 1 GB, Pro 100 GB) before the upload day: 5,000 resumes are roughly 1-3 GB |
| Duplicates | The same file (same bytes, SHA-256) from any laptop is stored once; the run reports it as "already there". Running the same folder again, or after a dropped connection, is safe |
| Download date | Kept per file and used as the filter ("This year" by default) in the list, the Excel and the ZIP. A browser cannot read a file's true created date, only its modified date; for a file in Downloads that is the download day |
| Laptop | A name typed once per laptop ("Roohi's laptop"), remembered by that browser; a browser cannot read the machine's name. The Excel's Summary tab counts per laptop |
| Excel | Built from the database on demand (**Download Excel**): one row per file with an Open link back into the portal, plus a Summary tab per laptop. There is no sheet to upload: the sheet is the output |
| Background | The upload runs while the tab is open (a web page can only read the laptop's files while it is open); other tabs can be used meanwhile, and a closed tab just means running it again. Phase 2's reading runs on the server in the background, like sheet preparation |
| Who sees it | Every HR login: **Candidate Search** is in the HR sidebar (`/hr-tickets?tab=candidates`), marked **Beta**; the Tech console keeps its tab. Same access rule as before (`access.ts`) |
| Conflicts in phase 2 | Agreed now: a resume fills only a candidate's empty fields; what HR typed stays, and the panel shows the differences |
| AI | None in phase 1 (no model call anywhere in it), so no Agent Spec block here |

## Decisions (owner, 2026-11-10): resumes linked to candidates, phase 2

| Question | Answer |
|---|---|
| How a resume finds its candidate | Its text is read in the background (`unpdf`, `mammoth`; no AI) and the emails and 10-digit mobiles in it are kept. A file is linked to the candidate with the same email, else the same phone (the keys the sheet import de-duplicates by). **Either** matches, not both: resumes often carry one, and the panel says which matched. Name matching was dropped: too many wrong links |
| Both directions | New files are matched when read; new or edited candidates (a sheet import, an added or edited record) are matched against the stored files right away, and the cron catches anything left |
| By hand | **Attach a resume** in the candidate's panel searches the files not linked to anyone; **Detach** marks a wrong match, and a detached file is never matched again by itself |
| Where it shows | **Resume** / **No resume** on each search result, the files in the candidate's panel, a **Resume on file** filter (Any / Has / No), the sheet upload summary ("N of the sheet's candidates have a resume"), the Resumes list (Candidate and Text columns, "Linked or not" filter), the Excel (Candidate, Matched by, Text) |
| Reading `.docx` (option C) | A `.docx` opens as a page in the portal (mammoth → HTML, strict content security policy, nothing in the file can run); the original stays downloadable. A PDF opens in the browser's viewer. No conversion service: few resumes are Word files, and almost none the old `.doc` |
| Files with no text | Scanned PDFs and old `.doc` files are marked "Couldn't read" with the reason, listed under "Not linked yet", and attached by hand |
| AI | None in phase 2 either (reading text and comparing keys is code), so still no Agent Spec block; phase 4 (reading details with a model) ships with one |

## Decisions (owner, 2026-11-10): one-click re-upload per laptop, phase 3

| Question | Answer |
|---|---|
| One click | **Upload new resumes** reads the Downloads folder and uploads the likely resumes downloaded since this laptop's last upload (a day before the newest download already stored, `sinceLastUpload`; this year on a first run), with no review step. Files already stored are skipped anyway. **Review a folder** keeps the old pick-and-tick path |
| Remembering the folder | Chrome / Edge keep a handle to the chosen folder in this browser's IndexedDB (`folder-store.ts`, File System Access API); later runs read it straight away, after the browser's own "allow?" prompt. Other browsers get the folder dialog each time, then upload by themselves. Nothing about the folder reaches the server. "Forget the remembered folder" clears it |
| Per laptop | The summary's `lastUploadedAt` per laptop (`candidate_resume_summary` plus one small query per laptop; no migration). The page says "last uploaded on 9 Nov (212 files); files downloaded since 8 Nov are ticked" |
| Reminder | A small "N d" tag on **Candidate Search** in the HR sidebar when this laptop (the name typed in the Resumes tab) has not uploaded for `RESUME_REMIND_AFTER_DAYS` (7) days; cached half an hour per tab |
| Laptop names | A dropdown of the HR team (`RESUME_LAPTOPS`: Roohi Idrishi, Sanil Parab, Neeti Upadhyay, Shwetha Gowda, Srushti Madhani), not a typed name |

## Decisions (owner, 2026-11-10): files that are not resumes

A Downloads folder holds job descriptions, invoices and the like; the name check cannot catch them all.

| Question | Answer |
|---|---|
| What decides | After the text is read (phase 2), a deterministic check (`looksLikeResume`): contact details plus resume words (experience, education, skills, …), against job-description / invoice words (we are looking for, responsibilities, apply, GSTIN, total amount, …). No AI |
| What happens | **Removed automatically** (owner's choice over flagging): the bytes are deleted; the row stays with status `rejected` (migration `20261110000002`) and the reason, so the same file is skipped on the next upload and HR can see what went ("Removed as not resumes" in the list, a count in the header). A removed file never matches a candidate and stays out of the Excel |
| Wrong call | The check is conservative, but a one-page resume with no contact details and few of the usual headings can be removed. The row's reason says why. A removed file cannot be restored (its bytes are gone); it is still on the laptop. To upload the same file again, delete its row first (it would otherwise be skipped as already seen), then use "Review a folder" and tick it |
| Deleting by hand | Tick boxes on the list, "select all on this page", **Delete selected (N)** with one confirmation (`POST /api/candidates/resumes/delete`, up to 200 at once) |
| Name check | Also unticks `JD`, `job description`, `offer`, `ticket`, and names starting with a portal's long random code |

## Decisions (owner, 2026-11-11): production plan, step 1

| Question | Answer |
|---|---|
| Live progress | While files are being read, the Resumes page refreshes the counts and the list every 4 s and shows "Reading resumes … 330 of 450" with a bar; every 20 s it nudges the server for a short run (`POST /api/candidates/resumes/read`, 6 a minute per user), the Sheets page's pattern |
| Many workers | Each run reads 4 files at a time (`RESUME_TEXT_PARALLEL`). Runs happen side by side (the cron, a burst after every upload, the page's nudges) and never collide: a run claims its files in the database first, and a dead run's files come back after 10 min. Past `RESUME_TEXT_MAX_INFLIGHT` (80) files mid-read for an organisation, a new run stands aside, so a burst of uploads from four laptops cannot swamp storage or the database |
| Tabs | One page width for all four views, so the Search / Candidates / Sheets / Resumes bar stays put |
| Index | `20261111000001_candidate_search_vector_index.sql`: an HNSW index for meaning search. A trigram index for the keyword "contains" filter was considered and dropped: the text it searches is computed across two tables (the view's `lookup_text`), so no index applies, and a scan of 50,000 short rows takes well under 100 ms anyway |
| Vector buckets | Supabase's new vector buckets were reviewed and not used: private alpha, a separate store that would split the filters from the vectors (two round trips instead of one query), and far more scale than this needs. Revisit past ~1M vectors |

## Decisions (owner, 2026-11-11): details read from resumes, phase 4

Decided on the owner's 50-resume sample (47 readable, 46 with contacts; one real resume with letter-spaced headings
would have been removed and is now accepted; one designer's portfolio is kept as "other"; 3 scans).

| Question | Answer |
|---|---|
| What is read | One structured call per resume (Control Center job `candidate_extract`): name, employer, designation, city, total experience, industry, skills, education (UG / PG / PPG, institute, type, year), every employer with dates, preferred locations, career break, defence background, a two-sentence summary |
| Model | **Claude Haiku 5.5** by default, Sonnet 5.5 as backup, Opus selectable in the Control Center (owner's choice on the recommendation: the step fills empty fields only and HR reviews everything, so the fast tier first; one dropdown to change). Cost per resume at today's rates: Haiku ≈ ₹0.03, Opus ≈ ₹1.2 |
| What it changes | A linked candidate: **empty fields only**; what HR typed stays. Skills are merged. The summary and the resume's text are always set. An unmatched resume becomes a **new candidate** with source "Resume" (name from the resume, contacts from phase 2, sourcing date = download date) through the same `createRecord` the portal uses, so a person seen twice is still one candidate |
| Search | The resume's text joins keyword search (full-text, whole words, on `resume_fts`), skills and the summary join `lookup_text`, and both go into the profile text that is embedded, so meaning search sees them. Before migration `20261111000002` the panel falls back as before |
| Privacy | Emails and phone numbers are masked before the text goes to the model (the code already has them); the name is read because a new candidate needs one. Nothing else leaves |
| Scans | A scanned PDF has no text for this step to read (3 of 50 on the sample). Since 2026-11-11 the scan reader types it out first: see "scanned resumes" below |
| Portfolios | Kept as **other documents**: bytes stay, never matched, out of the Excel, own filter in the list |
| First real upload (2026-11-11, 50 files) | Two PDFs failed three times with Postgres "unsupported Unicode escape sequence": their text carried a NUL character. The reader now drops NULs before saving, and a file given up on leaves the extraction queue (`extract_status` 'skipped'); the summary's extraction count only looks at files whose text is ready. Before that, the two stuck rows held the progress bar at 98 of 100 forever. Three files were true scans (image-only PDFs): they need OCR or a PDF-to-model read, not built yet |
| Sample run (2026-11-11, Haiku 5.5, `scratch/resume-extract-sample.ts`) | 46 resumes sent: 43 read first time, 3 replies trimmed by the validator (too many skills / long lines; the validator now trims instead of refusing). ~3,200 tokens in and ~1,000 out per resume, **₹0.074 per resume** (₹3.18 for the run; 5,000 resumes ≈ ₹370), ~5 s per call. Read by hand: names, employers, designations and degrees right on every readable file; two names came back partial ("SUTAR", "Amith") where the resume itself abbreviates; total experience is often left null when dates are vague (correct per the prompt). Two of the API's schema rules learned the hard way: a nullable enum must be `anyOf`, and at most 16 nullable fields per schema |

## Agent Spec — Candidate Search resume reading (phase 4)

**1. Workflow or agent?** workflow `[BAA p.104]`
   Justification `[BAA p.115]`: the pathway is fixed (read text → mask contacts → one structured call → validate → fill
   empty fields or create the candidate → rebuild the profile text), so neither (a) nor (b) applies. No tools, no loop.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: no deterministic path exists for reading free-text
   resumes; the deterministic steps (contacts, "is it a resume?") run first and this step only sees what they passed.
   Accuracy on the owner's 50-resume sample is measured by the sample run (`scratch/resume-extract-sample.ts`) and
   recorded in this doc's phase 4 decisions once run.

**2. Context** `[BAA p.112]`
   The masked resume text (≤ 12,000 characters) and nothing else: not the sheet row, not other resumes, not HR's edits.
   The merge with what HR typed happens in code, so the model cannot overwrite a human value.

**3. Cost of a false positive** `[BAA p.112]`
   Low: a wrong value lands only in an empty field, every value is re-validated in code (zod, ranges, enums), HR sees
   it in the panel and can edit it, and nothing is sent to a candidate. By L10 the fast tier → **Claude Haiku 5.5**,
   backup **Claude Sonnet 5.5** (job `candidate_extract`), effort low.

**4. Tools** — none. The model fills a JSON shape; the code executes.
   | tool | when-not-to-use reviewed `[BAA p.107]` | errors as text `[BAA p.94]` | args validated `[BAA p.93]` | MCP `[BAA p.106]` |
   |---|---|---|---|---|
   | (none: structured output only) | N/A | N/A: JSON-schema output, re-validated with zod; a bad reply goes to the next model, then the file waits for the next run (3 tries, then "failed") | yes (`parseExtractReply`, `applyExtraction` fills only empties) | N/A |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (12). Explicit no-skip clause: yes. Single-shot tone example: yes (one shortened resume →
   one reply). Never-invent rule: yes (step 11). Terminal state written to data: the file row's `extract_status`
   (`done` / `failed` / `skipped`), the model's answer (`extracted`), `extract_model`, `tokens_in` / `tokens_out`,
   and the candidate's columns.

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat? Each resume is read once; the same resume uploaded again is skipped by its hash, so there
   is nothing to learn across runs → no write tool.

**7. Multi-agent?** `[BAA p.116]` Its own Control Center job and prompt, apart from parse / rank / fix / suggest:
   different context, failure mode and model tier (per-task model).

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: per-file status and error on the row, model name, a server log line per file; a busy model (429 /
   overloaded) pauses the run instead of counting as a failure; stale claims recover after 10 min.
   Quality assurance (rubric) `[BAA pp.96–98]`: **NOT BUILT.** The sample run gives field-fill rates and a by-hand read
   of the 50; a rubric grader must be a non-Claude family (L6). Proxy later: HR edits of a filled field.
   Tool interaction `[BAA p.95]`: N/A (no tools). Call count fixed: 1 per resume (+ backups on failure).
   Agent efficiency `[BAA p.119]`: one call per resume, text capped at 12,000 characters; **tokens are recorded per
   call** (`tokens_in` / `tokens_out`; `models.ts` now returns Claude's usage), so ₹ per resume is a query.

**9. Trace** `[BAA pp.119–120]`
   Run telemetry: the file row (status, attempts, error, model, tokens, time) and server logs; not the
   `backend/lib/agents` runtime. Ad-hoc testing `[BAA p.116]`: PGlite integration tests with a scripted model
   (`tests/candidates/resume-extract.test.ts`); the live sample run on 50 real resumes before the rest.

**10. Laws knowingly violated, and why**
   - **L6 / L5 quality axis**: no rubric grader yet; the sample run and HR's edits are the quality signal.
   - **L2**: no A/B against another model on a labelled set; the Control Center dropdown is the switch once one exists.

## Decisions (owner, 2026-11-11): scanned resumes, kept documents, the laptop name

Asked after the first real upload: "the files which have image-only scans need to go to claude as images which would
be scanned. but only the image only files", and "what is this other document? why does it not open?".

| Question | Answer |
|---|---|
| Which files go to the model as pictures | **Only a PDF in which the text reader finds no text.** It is set to `text_status` 'scan' instead of "couldn't be read". Every other file keeps the free path (no AI to read text). A Word file with no text stays "couldn't be read" |
| What the model does | One call per scan (`resume-scan.ts`, Control Center job `candidate_extract`, Haiku 5.5 then Sonnet 5.5; Claude models only, since the PDF pages are read as pictures). It types out what is on the pages and nothing else; a word it cannot read becomes `[unclear]`, and an email or phone is never guessed |
| What happens to the text | The same step as every other resume (`saveResumeText`): "is it a resume?" (a scanned invoice is removed, a scanned portfolio kept aside), emails and phones, the match to a candidate, then the details reader. So a scan costs two calls: typing out, then details |
| Limits | More than **6 pages**: not sent (a brochure or a book, not a resume), marked with the reason. Nothing readable on the pages: marked with the reason. Three failed tries: given up. A busy model pauses the run without using a try. A call is not started with under 20 s of the run left |
| Privacy | Unlike the details call, nothing can be masked: the email and phone are exactly what has to be read off the page. The scan goes to the same Claude API the details call uses, and to nothing else |
| When it runs | In the every-minute cron and in the Resumes page's nudge, after the text step and before the details step, inside the time those leave (about 3 scans a minute in the background, more while the page is open). Not in the burst right after an upload |
| Live check (2026-11-11, the 3 scans of the owner's 50, Haiku 5.5, `scratch/resume-scan-sample.ts`) | Two one-page scans: both typed out with the email and phone found, no `[unclear]`, both pass the resume check; **about ₹0.06 each** (2,464 tokens in, 790 to 1,151 out), 3.5 s and 6.5 s. The third is a 74-page scan: refused before any call |
| "Other document" would not open | A bug: Open and Download only served files with status 'ready'. A kept document ('other') still has its bytes and now opens and downloads like a resume; a removed one still does not |
| Laptop name | **Required** before an upload, in the page (buttons stay off until a name is chosen) and in the API (400 without it): the first real upload stored 50 files under "Not named", which breaks "since this laptop's last upload". Files already stored without a name keep the "Not named" filter |
| Database | Migration `20261111000003_candidate_resume_scans.sql` (two more `text_status` values, `scan_model`, `scan_tokens_in` / `scan_tokens_out`); it also puts the scans already marked unreadable back in the queue once. Before it is applied a scan is marked "couldn't be read", as before |

## Decisions (owner, 2026-11-11): the redesign, phase 1

Asked after the first use by the HR team: the module "looks too basic and dull", and it should feel like a product a
large company would use. Owner's rules for this phase: keep **every** existing feature (all filters, the keyword bar
with starred keywords and AI suggestions, Paste a job description, Rank with AI, the sticky filter panel), and take the
uploader's name from the login instead of a list. Mockups: claude.ai artifact "Candidate Search Redesign" (private).

| Area | What changed |
|---|---|
| Density | The app's `globals.css` redefines Tailwind's `.p-1…6` and `.gap-1…6` on an 8px scale (`p-4` = 32px, `gap-2` = 16px), so every screen here rendered about twice as loose as its code said. Inside `frontend/components/candidates/` the two-axis utilities (`px-`/`py-`, `gap-x-`/`gap-y-`), which `globals.css` does not touch, are used instead. Nothing global was changed |
| Tab bar | Each tab shows its count (candidates, sheets, resumes). Beside the tabs: "Reading N resumes" while the background readers work, and "N need attention"; both open the Resumes tab |
| Search | Unchanged: keyword bar, exclude keywords, AI suggested keywords, Paste a job description, every filter, the resizable sticky filter panel, sort, Rank with AI, "show more", blank details, the "remove a filter" hint. New: result cards at about two thirds of the height; **the lines of the resume around the keywords**, keywords marked (`snippet.ts`, no AI; without keywords, the resume's summary); a tag for where the record came from; tick boxes with **Set status** and **Export to Excel** (a CSV built in the browser, formula-safe); on a wide screen a **quick view** beside the list (Call / WhatsApp / Email links, "Why this match" when ranked, skills). "What the search understood" is one compact block |
| Candidate | Opening a candidate is a **workspace**: the resume's text on the left with the search keywords marked, the details on the right. The text is what the reader took out of the file (`?text=1` on the resume route); "Open original" still opens the file in a new tab. A resume typed out from a scan says so. The Candidates table opens the same workspace (the full record is fetched) |
| Why text, not the PDF | The site's security headers forbid framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`, no `frame-src`), and CLAUDE.md does not let a task loosen them unasked. Showing the PDF itself inside the page needs that header changed, or a PDF renderer library; neither was done |
| Candidates table | Columns: candidate, current role (designation, company, city), sourced for, relevant experience, notice, expected, status, **came from** (the sheet, "From resume" or "Added manually", with "Resume on file" under it), updated. A name opens the workspace. Ticked rows: Set status, Export to Excel, Delete. The source filter tells "Added manually" from "From resume" |
| Labels | "Added by hand" is now "Added manually"; a candidate the system created from a resume is "From resume" (`recordOrigin`, by `candidate_source = 'Resume'` and no sheet) |
| Edit form | Industry, institute, UG / PG / PPG, degree year, education type, skills and "would move to" can be corrected by hand (`PATCH /api/candidates/[id]`). A resume read later still only fills what is empty |
| Resumes | A hub: who is uploading comes **from the login** (`uploaderName`: the profile's name, else the email's first part; the browser's `device` is ignored); files can be dropped on the page; each team member's last upload; a four-stage strip (stored, text read, linked, details read); one **Needs attention** list (text or details that could not be read, and documents kept aside) with open / download / delete. The filters sit on one row (`INPUT` carried `w-full`, which beat `w-auto`: the new `FIELD` has no width) |
| Long scans | A scan over 6 pages is filed as an **other document** (kept, never matched) instead of "couldn't be read" |
| After an edit | The saved record comes back with its resume fields (`getFullRecord`), and the list merges it into what is on screen. Before, any edit or status change blanked the resume details of that card until the next search |

Checked by eye before hand-over with a local harness (`scratch/ui-harness`, git-ignored): the real components, sample
data behind a mocked `fetch`, the app's own CSS, screenshots in headless Chrome at 1707 px and 1800 px wide (the app
scales every desktop screen to about that width, `useAppZoom`) and at phone width. Not checked in the real app with a
login.

Not in phase 1 (need new tables; shown in the mockup): saved searches, shortlists and stages tied to requisitions,
notes and a timeline per candidate, the "where each value came from" tags, call / WhatsApp logging, duplicate merge.

## Decisions (owner, 2026-11-11): the redesign, second round

Seven points from the owner after using phase 1 in the real app.

| Point | What was done |
|---|---|
| 1. Needs attention | Each row has a tick box, with "select all", "Clear" and "Delete selected" (the existing bulk delete, at most 200 files). The list is about six rows tall and scrolls inside itself, so a long one does not push the library down. Up to 180 files are loaded into it; "Show all in the list" covers more. A long scan that an earlier version marked "couldn't be read" is refiled as an other document by the app itself (`refileLongScans`, on the summary route's turn) |
| 2. Quick view | Closed until a candidate's **card** is clicked (anywhere on it; the controls inside keep their own job), with a close button. Closed, the list has the full width. On a row too narrow for it, the name opens the full profile as before |
| 3. Blank details | Designation and company left empty by the reader are taken from the **latest employer** the resume lists, and total experience from the **months its employment dates cover** (overlaps counted once, gaps left out; `infer.ts`, no AI). Filled into empty fields only, for new resumes (`applyExtraction`) and for people read earlier (`inferMissingDetails`: the cron, and the summary route at most every 5 minutes per organisation). Each such value is marked **"worked out"** on the card, the quick view and the profile (migration `20261111000004`, `candidates.inferred_fields`); a value HR types loses the mark. **Never worked out: notice, salaries, role sourced for** (a resume does not state them). On the card a fact with no value is left out instead of shown as a dash; education and skills from the resume are shown |
| 4. Resume in the Open view | A structured page (`ResumeDocument`). First a profile with the same sections for every candidate (summary, experience with dates, education, skills), built from what the details reader found. Then the file's own text laid out by rule (`resume-format.ts`): known section headings set in bold in one style, lines the file broke mid-sentence joined, bullets kept, skill lists as labels, job lines with dates in bold; "Plain text" shows it as read. Checked on the owner's 50 files: 44 of 47 readable ones had at least one heading recognised |
| 5. Empty space | The module uses the page's full width (no 1440 px cap) |
| 6. Sort | Owner: "I meant by sort". Eight orders instead of three: Recently sourced, Recently added, Recently updated, Name A to Z, Most experience, Most relevant experience, Shortest notice, Lowest expected salary. A record with no value for the order comes last. **Not built: "Best keyword match"**: ordering by how well a resume matches needs a database function; Rank with AI does that job today |
| 7. Card readability | Text in the full text colour, values on the larger number scale, grey only for small labels; the module's small-label colour went from the tertiary to the secondary text colour (42% ink failed contrast) |

What rules cannot do (point 4): a PDF made from a two-column design template often comes out of the reader with its
lines out of order (seen on several of the owner's files), and no formatting rule can restore the order. For those
files the profile on top is the reliable part and "Open original" shows the file. Having the model write out the
whole resume in sections would fix it, at about twice the reading cost per resume; not done.

## Decisions (owner, 2026-11-11): the source folder, quicker suggestions, a steady upload panel

| Point | What was done |
|---|---|
| Source folder | Owner: "an option like a source which keeps the folder path selected and selectable … the user will just click on the upload button and it will automatically fetch the resumes from the selected folder from the previous upload date." The folder memory already existed (phase 3) but was invisible. The Resumes page now has a **Source folder** row: the folder's name, whether the browser will read it without asking ("Ready") or ask once ("Browser will ask to allow"), **Change** (the folder window, once) and **Forget**. "Upload new resumes" reads that folder and its sub-folders with no file window and sends what was downloaded since the day before this person's newest upload (unchanged rule, `sinceLastUpload`). Nothing about the folder reaches the server; it lives in the browser's IndexedDB (`folder-store.ts`) |
| Suggested keywords | Owner: "you dont need to first search and only then display the keywords. it should also quickly display the words that are not present in the corpus. the result search must be done after selecting the keywords." Three changes: (1) every term the model offers is shown the moment it answers, none dropped; (2) how many candidates have each term is asked in a second request and filled in beside it (0 = none yet); (3) while a keyword is still being typed (3 letters, 400 ms pause) its suggestions are already asked for, so they are usually there when Enter is pressed. The list still refreshes only when a keyword is picked (owner chose "A": no other change to searching). See the Agent Spec change below |
| Upload panel | Owner: "this tab is kind of glitching while uploading, like moving up down again and again." Cause: the line with the current file's name was removed and put back between files, so the panel changed height many times a second. The line now stays, at a fixed height, showing the last file named. "Uploaded" used to stay at 0 until a whole batch of 50 was confirmed; it now counts each file as it reaches storage and is corrected by the confirmation |

## Decisions (owner, 2026-11-12): going live

| Point | What was done |
|---|---|
| Resume routes missing on the deployed site | The ignore rule `resumes/` (for the sample resume folder) matched every folder of that name, so `app/api/candidates/resumes/` was never committed and the deployed Resumes page got a 404 on every call. The rule is now `/resumes/` (the top-level folder only) and the nine routes are committed |
| One upload button | Owner: "i want the upload new resumes button to behave the same way as before where the users can upload the downloads folder", then "can we combine these 2 buttons". The newer folder picker refuses Downloads ("contains system files"; Chrome, Edge and Brave all block it, a page cannot change that). So with no source folder set, **Upload new resumes** opens the ordinary folder window in every browser (it accepts Downloads) and the upload of what is new starts by itself. **Review a folder** is removed: it had become the same button. Reviewing before sending is what Choose files and dropping files are for |
| Source folder | Now optional, and the row says so: Downloads itself cannot be remembered; a folder inside it (a Resumes folder) can, and then the button reads it with no window |
| Several people uploading at once | Two people preparing the same file in the same instant both found no row and both inserted; the unique index (organisation + content hash) refused the second insert and that person's whole batch of up to 50 files failed (recoverable with Retry, but alarming). `prepareResumeUploads` now reads the rows again and goes round once more (at most 3 rounds), so the batch goes through and the file is stored once. Test: "two people preparing the same file in the same instant" in `tests/candidates/resume-files.test.ts`, which failed before the change |
| Meaning-search index switched off | Owner: "just remove that feature so that it does not cause confusion as the current search screen does not use this index." A 3,000-row sheet sat at "Preparing 16%" for hours although it was fully imported: the bar counted records sent to the embedding service, whose free quota had run out (`Gemini embeddings failed (429)`, four refusals, a 10-minute pause each time). The Search screen HR uses (keywords, filters, Rank with AI) never reads that index; only the older free-text route `/api/candidates/search` does, and no screen calls it. So the index is **off unless the environment variable `CANDIDATE_MEANING_INDEX` is `on`** (`meaningIndexOn` in `config.ts`): the cron, the after-upload run and the page's nudge send nothing to the embedding service, a sheet shows Ready as soon as it is imported, and the free-text route searches by filters and words only. Nothing is deleted: the stored vectors stay, and switching it on resumes where it stopped. Tests: `tests/candidates/meaning-index-off.test.ts` |
| View issues: many rows at once | Owner: "i want an option to mass upload mass discard and more. also these processes must [go on] even after i close the box", then "mass discard means deleting those rows which the AI could not fix." In "Rows with issues": every row has a tick box and "Select all" ticks the rows shown; the ticked rows can be **fixed with AI, applied, marked reviewed or deleted** together. The list can be narrowed to **one kind of issue** (`issue-kind.ts`: the same problem with different values is one kind) or to **what the AI said** (has a fix / could not fix / not asked yet). When the AI has no change to suggest for some rows, one line offers **"Delete these N rows"**. Deleting asks first, then moves the records those rows became to Deleted (restorable from the Candidates tab, Show deleted) and closes the rows' issues with the note "record deleted by HR", so they leave Needs review and the sheet's flagged count drops (`discardRows` in `ai-fix.ts`, route `sheets/[id]/discard`, the module's usual login check and delete limit). A row whose record was deleted earlier is closed too. **The work goes on after the box is closed**: asking, applying, marking and deleting live outside the box (`issue-jobs.ts`), the Sheets page shows the progress beside the sheet, a message appears when it ends, and the suggestions are still there when the box is opened again. The AI part is unchanged: same job (`candidate_fix`), prompt, context and model, so its Agent Spec stands as written; deleting involves no model |

## Decisions (owner, 2026-11-15): the Recruitment build, steps 2 and 3

Branch `feat/hr-ats-update`; plan in `docs/RECRUITMENT_ATS_IMPLEMENTATION_PLAN.md`. The HR team keeps the current look; only functionality changes.

| Point | What was done |
|---|---|
| "Technical Executive · 16" in the dropdown became 462 results | Two different counts. The dropdown counted records whose *Role column* holds the words; the search also matched the resume text, where `plainto_tsquery` took "technical" and "executive" **anywhere** in the file, so every executive with "technical skills" on their CV came through. Now (1) a keyword of several words is matched in the resume as a **phrase** (`phfts`: the words together, in order) and (2) the keyword box's number is the number the search returns once the word is picked (`filterOptions` counts with `keywordCounts`, the same match as the list). The column counts still rank the dropdown. Tests: `tests/candidates/keyword-groups.test.ts` |
| Must-haves "hard-core" | Starred chips were already enforced in SQL. New: a chip can hold **alternatives** (`KeywordToken.alts`): "MEP / HVAC / VRF" is one chip, and a record passes it with any one of them. Starred = every chip must match (any spelling); unstarred = at least one unstarred chip. `keywordTerms`, `keywordLabel`, `allKeywordTerms` in `filters.ts` are the one place that reads a chip; the ranking and the snippets get every spelling |
| Boolean typed like a job portal | `boolean.ts`: `facility AND (MEP OR HVAC) NOT fresher`, `"technical executive"`, `MEP / HVAC`. AND = starred chips; OR inside brackets, a plain `a OR b`, or `/` = one chip with alternatives; NOT = an exclude; quotes keep words together. AND / OR / NOT count only in capitals, so "Design and Build" stays one keyword. What cannot be read is refused with a one-line reason and nothing is added. The keyword box (`TokenField.onTyped`) hands what was typed to the bar first; a plain word is added as before. Owner: no instruction text in the bar — the one existing hint stays, and the rules sit behind a "?" (`HowToSearch`). **Editing a chip (owner 2026-11-17)**: each keyword chip has **+ or**; while it is on (the chip is ringed and a line under the box says "Adding to …"), a pick from the list, a typed word (or "a / b", "a OR b") and an AI suggestion are added to that chip as "/" words instead of new chips, and the AI suggests words for that chip only. Done, Escape on an empty box, or leaving the box ends it. Each word of a chip with more than one has its own small × (on hover or focus): that word goes, the next one leads, the star stays (`TokenField` `onOr` / `onRemoveTerm`, `KeywordBar` `addToChip` / `removeTerm`) |
| Where it matched | Each result lists its keyword chips with **record**, **resume** or **record + resume** (`CandidateRecord.keywordHits`, computed with the same resume read as the snippet). A chip with alternatives names the spelling that matched; a chip whose match the page cannot see is left out rather than shown wrong |
| JD upload | The "Paste a job description" panel gains **Upload a JD** (PDF, Word or text, 5 MB). `POST /api/candidates/understand` takes a form with `file`, reads its text with the resume readers (`extract-text.ts`), then reads it as before. A JD may be 20,000 characters (`MAX_JD_LENGTH`; longer is cut, with a notice), the search box stays at 4,000 |
| Migration 20261115000002 (step 4) | One file, applied by a person: the `others` status; `candidates.blacklisted_*`; `candidate_positions` and `candidate_position_members`; `candidate_actions` (insert-only: a trigger refuses UPDATE and DELETE); `candidate_resume_files.keep_as_resume`; `candidate_filter_records` recreated with `blacklisted`; `hybrid_search_candidates` with the blacklist left out of its pool. `candidate_records` is untouched so the first migration stays re-runnable. Until it is applied every new feature answers "needs a database update first" and the searches run as before (`noteBlacklistMissing`, `historyKnownMissing`, the claim retry in `resume-text.ts`). Tests: `recruitment-migration.test.ts` |
| Remarks, "Others", blacklist (step 5) | `actions.ts`: `changeRecordWithHistory` wraps every record edit: a status change, a remark, and a `field_edit` naming the changed fields go to `candidate_actions` with who and when. A remark is **required only for "Others"** (`REMARK_REQUIRED_STATUSES`; owner 2026-11-15: "you dont need to make remark mandatory for all, only for others"); the record's own remark counts when changed in the same edit. The panel shows the history newest first with "Add remark" (`ActivityTimeline`). Blacklist (`setBlacklist` / `clearBlacklist`, any HR user): reason from a fixed list, remark optional; the person leaves every search path (list, counts, dropdown, `hybrid_search_candidates`, Rank with AI through the list) unless "Show blacklisted" is ticked; the Candidates table has Hide / Only / Everyone. Routes: `[id]/actions`, `[id]/blacklist`; `PATCH [id]` takes `actionRemark`. Tests: `record-history.test.ts` |
| Pipeline per position (step 6) | `positions.ts`: a JD is saved as a position (title, where, the text, the filters HR confirmed, the preferences) from Search ("Save this job description as a position") or from the new **Pipeline** tab. Ticked results go in with "Add to position…" at **Sourced**; one row per PERSON per position. Stages: sourced → screening → shortlisted → interview → offer → joined; out of the flow: on hold, not responding, rejected, others (remark required). A move does **not** change the record's status (the record is the database view of the person; the stage is this position's view); every add, move and removal is in the history. Positions close and reopen; days open against a target (21 by default) show as ageing. Tests: `positions.test.ts` |
| Needs attention (step 7) | On a document kept aside: **This is a resume** (`markAsResume`: status `ready`, `keep_as_resume`, matched by email / phone at once, details queued). On a file that could not be read: **Attach to candidate** in the row (`CandidatePicker` over the Candidates list API, then the existing attach). On a file removed as not a resume (in the list under "Removed as not resumes"): **Allow re-upload** (`allowReupload`): the next upload of the same file reuses the row, is read from the start and is kept without being judged (`keep_as_resume` is honoured by `saveResumeText`). Tests: `resume-keep.test.ts` |
| The screens, to the mockup (step 8) | Owner: "go ahead with everything in the mockup". The module is **Recruitment**: one header row (name, six tabs Search · Positions · Pipeline · Candidates · Resumes · Sheets, Upload resumes) stands in for the HR page header and console bar, hidden on this tab (`HRTicketsContent.tsx`); the sidebar entry is renamed. **Positions tab** (`PositionsView.tsx`): a JD file or text is read by the Search reader and saved as a position from there; each row has a stage funnel, days open against the target, Search (filters loaded) and Pipeline. **"From the JD" strip** (`JdStrip.tsx`) under the keyword bar: the starred chips with "+N without" (one count query per chip, with that chip removed), the nice-to-haves, the location, the conflicts; "Save as a position". **Result cards** (`ResultCard.tsx`): the same content in about half the height: facts on one line, education and sourced-for on the next, skills and keyword matches on one row, the remark and the resume line one line each, status and contact last. **Drawer tabs** Overview · Resume · Activity · Positions (`MembershipsList`, route `[id]/positions`). **Pipeline**: a six-number strip (in pipeline, awaiting screening with those waiting over 2 days, interviews, offers out, days open, from the database = records that came from a sheet), drag-and-drop between columns (the browser's own events), a table view, and "Search the database for this JD". The Resumes tab already had its totals strip. **Second pass (owner 2026-11-15, "exactly like the mockup")**: the candidate panel is one column (640px): the person, the action row (status pill → inline "Change status" with the two-column status grid and a remark that is required only for Others; Add to position; Add remark, which opens Activity with the box focused; Attach a resume, which opens Resume with the picker; Blacklist… inline, red, at the right), then the tabs with the match card and essentials on Overview. Pipeline: one position select ("Title · Location · open N d"), Recruiter and "search the database for this JD" beside it, Board | Table, Export (logged), + Add candidates; three cards per column then "+N more"; each card has the avatar, the italic remark, Resume / No resume, who moved it and the days (red border when waiting over 2 days); the four out-of-the-flow boxes are dashed drop targets that open on click. Resumes: Needs attention rows are kind · file and why · what to do (an always-visible "Attach to candidate" box on an unread file, a note on a kept-aside document, Allow re-upload / "It was a JD, fine" on a removed one, listed from `link=rejected`) · actions; the library table is File (size · downloaded), Candidate (avatar, or "Not linked · no record with this email or phone"), Details, Uploaded, Laptop, with Create candidate on a read, unlinked file (`POST /api/candidates` then attach). Search: the selection bar goes dark with Add to position · Change status · Export (logged) · Clear; the count reads "N candidates have every starred keyword · M more have one of the two" (one extra count with the stars taken off). Positions rows show the recruiter (`recruiterName`, from `recruiter_id`); members carry `stageChangedByName` |
| Calls (owner 2026-11-16, plan P3 + P7; migration `20261116000001`, bucket `candidate-calls`) | A fifth tab on the candidate's panel (`CallsTab.tsx`). **Add a call**: a recording (mp3, m4a, wav, ogg, webm; 25 MB, the transcription service's limit) goes from the browser straight to the private bucket with a one-time link (`POST /api/candidates/calls` → PUT → `/[id]/confirm`), or a transcript is pasted; the position (optional, its JD is read too) and the call date (owner 2026-11-17: the "candidate was told the call is recorded" tick was removed, "its not needed"; a **Choose a file** button sits beside the drop zone). Every upload is a `call_logged` entry in the history. **The pipeline** (`backend/lib/callInsights/`, run after the response with `after()`, polled by the tab every 3 s): claim the row → Groq Whisper with time stamps (job `call_transcribe`, large-v3 first for Hindi / Hinglish) → one structured Claude call (job `call_analyse`, Opus 5.5 → Sonnet 5.5; prompt and checks in `contexts/candidateScreening.ts`) → `status = done`. A run that dies shows as failed after 10 minutes; Retry claims it again and never transcribes twice. **What HR sees**: sentiment with its confidence, interest in the role, the suggested next step (advisory), a 2–3 sentence summary, the mood over the call as a strip with the quote where it turned, the concerns and red flags (each only with a quote), the facts heard (current and expected in-hand, notice, location, reason for change) beside the record's values with **Apply** per fact (`/[id]/apply`: `updateRecord` + a `field_edit` from the call; the reason becomes a remark; `applied_facts` on the row), and **Apply all (N)** when two or more facts differ (owner 2026-11-17): a confirm lists each change (on record → heard), then one request applies them together (one record update, one history entry). **Overwrite warning** (owner 2026-11-17): Apply on a fact that would replace a different value already on the record (a sheet's salary, notice or location) first shows "X is A on record (this record came from <sheet>). It will be overwritten with B." with **Keep** (nothing changes, Apply stays) and **Overwrite**; a fact that fills an empty field applies at once. Apply all marks those rows "will overwrite" and says how many. The history entry keeps the replaced values: `field_edit` meta `changes: [{ field, from, to }]` and `calledOn`, shown as "Expected in-hand: ₹35K → ₹29.2K / month · from the call on 16 Nov", the transcript with a player (`/[id]/audio` redirects to a 10-minute private link; click a line to play from there), Read it again, Delete (soft-delete + the bytes leave the bucket). Nothing on the record changes by itself; no status ever changes from a call. **Rounds (owner 2026-11-17, migration `20261117000001`)**: each call has a round (Screening, Interview round 1–3, HR / offer discussion), suggested from the candidate's stage in the position and changeable on the call (then "Read it again"); interview rounds are read by their own prompt for answers (shown clearly / partly / weak, each with a quote), must-haves not covered and questions for the next round, judged on content only. **CTC fix**: pay said as CTC ("2.4 LPA") is marked CTC, not in-hand; Apply asks first and Apply all leaves it out. Agent spec: `docs/agents/call-insights-spec.md`. Tests: `calls.test.ts` |
| The panel from the pipeline (owner 2026-11-17) | Opening a person from the **Pipeline** tab gives the panel the position (`PipelineContext.tsx`). A **strip** at the top shows the position, the stage there, days in it and who moved it, with **Move to…** (any stage; Others needs a remark), **Schedule interview** (when, how, with whom, a note; ticks "Also move to Interview" while the person is before Interview), **Shortlist** / **Reject** (the move, then the WhatsApp update offered with the kind and position filled, as a drop on the board does), **Add feedback** (round, 1–5 rating, Move ahead / Hold / Reject, the notes; the stage does not change by itself) and **Remove from position** (then the next person opens). **Arrows** walk through the people of the column the card was opened in (the whole table from the table view). **Edit** opens the record's form in place and returns to the panel. **Overview** gains **Fit for <position>** (`position-fit.ts`, pure): experience, notice, expected in-hand against the budget, location (where they are or would move to), each meets / outside / not known, and the must-haves and education to check in the resume. **Activity** shows this position's entries first, with **Everything** beside it; a remark typed in the position's view is filed under the position. Interviews and feedback are `remark` history entries with `meta.kind` (`interview` / `feedback`) and the position, so no new table: `POST /api/candidates/[id]/actions` with `{ note: { kind, positionId, ... } }` (`addPositionNote`), refused when the person is not in that position. Tests: `pipeline-panel.test.ts` |
| JD library with versions (owner 2026-11-17, "go ahead with the JD library"; Stage 3 of the Recruitment Module spec; migration `20261117000002`) | `jd-library.ts`. The Positions tab has **Positions | JD library**. A JD is one per role (title, department) with every saved text kept as a numbered version: `candidate_jds` (current version, preview, last used), `candidate_jd_versions` (insert-only: a trigger refuses UPDATE and DELETE), `candidate_jd_uses` (the JD and version each position was opened from, one per position). **Add a JD** (paste or upload PDF / Word / text, read by the same text extractor as a position's JD); **Open** shows the text, every version (date, who, what changed) and the positions opened from it; **Edit** saves a changed text as the next version (a rename alone adds none); an earlier version can be read and **restored as the next version**; **Duplicate** copies the current text as a new JD; **Delete** is soft (versions and position links stay). **Open a position** from a JD (or **From the JD library** on the Open a position card, or **From the library** inside the position form) reads that version into the form with the same reader as a pasted JD; the position records the JD and version (`POST/PATCH /api/candidates/positions` `jdLibrary: { jdId, version, save }`). In the form, a changed text can be saved as the JD's next version, a pasted JD can be saved to the library as a new JD, and **Unlink** removes the link. Position rows show "JD: <title> v2", and "the library now has v3" when it moved on. Routes: `GET/POST /api/candidates/jds`, `GET/PATCH/DELETE /api/candidates/jds/[id]`, `POST /api/candidates/jds/[id]/duplicate`. No model call of its own. Not built yet (Stage 3's other two parts): drafting the job post, posting channels. Tests: `jd-library.test.ts` |
| Manpower requisitions, Stages 1 and 2 of the Recruitment Module spec (owner 2026-11-17: "continue with the requisition feature, make sure to follow these stages and rules"; migration `20261117000003`) | `requisitions.ts`, `requisition-notify.ts`, `RequisitionsView.tsx`, `ApprovalSettings.tsx`. **Stage 1 (hiring manager)**: the form (role, department, location, positions, new or replacement and who is replaced, budget band min and max CTC per year, skills, minimum experience, qualification, target joining date, justification, reporting manager); save as draft or submit; the system shows the last requisition for the same role and numbers it `REQ-2026-0001` (`recruitment_next_requisition_no`, a per-organisation counter). **Owner 2026-11-20: requests are raised only from the logins** ("it must be only for the logins"): a **Hiring requests** sidebar item (`/[orgId]/hiring-requests`, `HiringRequestsPage.tsx`, `HiringRequestsNavLink.tsx`, placed next to Petty Cash in every login sidebar) for the roles and people the Tech team picks in the Tech dashboard's **HR Configs** sidebar tab (owner: "i dont want it in settings"; "Who can raise hiring requests", `RecruitmentRaiserSettings.tsx`, `/api/recruitment/raisers`, `organization_settings.recruitment_config.raisers`; set by Tech and admins, nobody until set; `POST /api/recruitment/requisitions` refuses anyone else). HR's **Recruitment → Requisitions** tab is the tracker only (who raised what, status, waiting on whom, age), with no "Raise a request". The Tech console and the department consoles have no sidebar slot for it yet. The view itself serves both: the tracker (status, waiting on whom, age in days, red over the 3-working-day SLA) and raising a request. Approvers who are not Tech decide from the one-time link in their email. **Stage 2 (the gate)**: the HR Head, then the Director. The HR Head ticks whether the role is in the approved plan (owner: "go with the simple tick box"; no headcount list). In plan and within the CTC level: the HR Head's approval opens the role and the Director is informed. Out of plan, or the budget band maximum above the CTC level set in Settings: it goes to the Director. Actions: Approve, Reject with reason, Send back for change (the manager changes and resubmits, same number, fresh clock), Put on hold (Resume by an approver). Approved = a position is opened in Positions with the title, department, location, openings, qualification, hiring manager (the raiser), skills as keywords, minimum experience, the configured target days and a summary naming the request and the band. **Rule**: nobody approves a request they raised; that level's backup takes it, else the other level; nobody configured = cannot submit. **Settings (owner 2026-11-20: the Tech dashboard's **HR Configs** sidebar tab, "Hiring request approvals", next to who can raise; changed by the Tech team and admins, read-only for everyone else; the HR Head and backup picked from the HR team (the Task Manager's Human Resources department or an HR role), the Director and backup from the org super admins; the people lists are the Task Manager's employee list; each save is recorded in `recruitment_stage_changes`)**: the HR Head and Director, each with a backup, the CTC level (LPA) and the target days (`organization_settings.recruitment_config`, `/api/recruitment/settings`); the module's events in the Omnichannel matrix add who else is told and on which channel. **Alerts**: the approver is always emailed with a one-time decision link (`email_action_tokens`, 7 days; `/api/recruitment/requisitions/act/[token]`: GET shows the request and the four choices, POST decides as that approver), and messaged on WhatsApp when `AISENSY_REQUISITION_*_CAMPAIGN` is set (templates in `docs/whatsapp_templates_hr.md` §1c); the manager is told every decision; reminders at 24 h and 48 h and escalation at 72 h (to the Director, or the Director's backup) once per level, from `/api/cron/requisition-reminders` hourly; every message in `recruitment_requisition_notices`. The approval trail (`recruitment_requisition_approvals`) is insert-only. Routes: `/api/recruitment/requisitions` (GET, POST), `/[id]` (GET, PATCH: edit, submit, withdraw), `/[id]/decide` (POST). Access: any active member of the organisation (`requireOrgMember`); what they may do comes from `requisitionAccess`. No model call. Tests: `requisitions.test.ts` (recorded senders; nothing is sent) |
| Outreach on WhatsApp (owner 2026-11-16, mockup board 7; migration `20261116000003`) | `outreach.ts`: after a card is dropped on **Shortlisted** or **Rejected** on the pipeline, a dialog offers to tell the candidate (`OutreachPanel.tsx`); the same body opens from the panel's **Send update** button with the kind and the position chosen first. The message is one of two Meta-approved AiSensy templates (`candidate_shortlisted_v1`, `candidate_not_shortlisted_v1`; `docs/whatsapp_templates_hr.md` §1b), only the first name and the role (the position's title, else the record's role) filled in. Checks before Send (`GET /api/candidates/outreach/preview`): not blacklisted, a 10-digit Indian mobile on record, not already told for this position and kind, a role to name; inside 9 am–7 pm IST Mon–Sat is a warning only. `POST /api/candidates/outreach` runs the checks again and sends through `AiSensyService.sendTemplate`; every attempt is a `candidate_outreach` row (a partial unique index allows one successful send per person, kind and position), a success is an `outreach_sent` history entry. A person clicks Send every time; nothing goes out on the stage change alone. Tests: `outreach.test.ts` (fake sender; no test may message a real number) |
| "Already in the database" (owner 2026-11-16; rule corrected the same day: "a row in the excel sheet maps to a resume, so this shouldn't be flagged"; migration `20261116000004`) | `known.ts`. A CV and the sheet row of the same person are ONE sourcing and link quietly. A flag means the person came a **second time**: **a second CV** for someone who already had one (`resume-text.ts` `flagSecondCvs`: `candidate_resume_files.duplicate_state = 'pending'`), or **a sheet row** for someone already in another sheet or entered by hand (`firstSourcing` skips this sheet's records and CV-made records). Second CVs wait in their own **Already in the database** section under Team uploads in the Resumes tab (not as tags in the list): the new CV, the CV on file, how the person was first sourced, and **Update the CV** (`POST /api/candidates/resumes/[id]/duplicate` `update`: this file is the CV from now on; the earlier one stays as an older version, and the candidate's panel lists the newest upload first) or **Delete this copy** (`delete`: bytes and row removed). The flags never name where a copy came from. Each flag is a `duplicate_flagged` history entry with `meta.rule = 2`; entries written under the first rule (every CV meeting its row) are hidden by `listActions`. Uploads may still say where they came from (optional "From": our own search, **Naukri**, job portal + name, vendor + name), kept on the file and the sheet. A same-bytes re-upload is skipped (not stored twice) and the summary names whose copy it was; when **someone else** uploads that same file (owner 2026-11-16, option 1), it is also noted in `candidate_resume_repeats` and listed under **Same CV uploaded again** in the same section (who uploaded it first, who again) with **Dismiss** only (`GET/POST /api/candidates/resumes/repeats`), plus a `duplicate_flagged` history entry with `meta.source = 'same_file'`. One open entry per file and person; the uploader re-running their own folder is not noted. **Fix in the same migration**: the permanent deletes (`candidate_purge_*`) cascade into the insert-only history and were refused once a person had any history; the trigger now lets a DELETE through only inside those functions. Tests: `known.test.ts` |
| Search for a position (owner 2026-11-16: "positions created from the Positions tab, not random positions") | `SearchFor.tsx` under the keyword bar: pick an open position and its must-haves, filters, preferences and JD load (`applyPosition`). The module is marked **Beta** in the header and the sidebar. (`topOptions` / `options?top=1` stays available for a dropdown of a column's common values.) |
| A position as a job record: the Create / Edit position form (owner 2026-11-16: "go ahead with the create position form, no approvals for now"; migration `20261116000005`) | `PositionForm.tsx` (used by the Positions tab and by Search's "Save as a position"): the JD (paste or upload, **Fill in from the JD**), the basics (title, department, designation, location, employment type, openings, hiring manager, priority, target days), the requirements (experience range, notice up to, budget in hand, education, must-have skill groups "MEP / HVAC / VRF", nice-to-haves, tools) and a summary. `POST /api/candidates/positions/read` runs the two readers side by side: the search spec reader (requirements) and the **position reader** (`position-reader.ts`: the job's own details, same job `candidate_parse`, 8 nullable keys); `position-draft.ts` (pure, shared with the browser) joins them into a `PositionDraft`, reads a saved position back into one, and builds the search the position runs with (`filtersFromDraft`: must-haves starred with alternatives, the rest plain, experience / notice / location / budget as filters). `candidate_positions` gains designation, employment_type, openings, hiring_manager, priority, education, budget_min/max_inhand, summary; before the migration the app reads and writes positions without them. Positions rows show the details, a priority tag and **Edit**. Tests: `position-draft.test.ts`, `positions.test.ts` |
| The JD reader, for real JDs | Tested against three of HR's JDs (AM – Operations, Sr Technical Executive, AM – Business Development). Changes to the parse prompt and `SearchSpec`: (1) `must.skill_groups`, at most 4, each the spellings CVs use for one must-have → one starred chip with alternatives (the Technical Executive JD lists 19 competencies; 19 must-haves would return nobody); everything else stays a plain keyword, ordering only; (2) titles expanded (AM → Assistant Manager, Sr → Senior) and cities under both spellings, Delhi NCR as its cities; (3) `conflicts`: a JD that gives two values for the same thing (AM – Ops: 4–8 years in the header, 8–12 in the profile; Noida, then "Bangalore" in the closing) is **not resolved by the model**: that key is left out of must and HR gets the options as one-click filter changes (`conflictChoices`, `mustPatch`), or leaves it out; (4) `must.max_total_exp_months`. The Agent Spec below is updated for the prompt change. Tests: `tests/candidates/jd-reader.test.ts`, `boolean.test.ts` |

## Agent Spec — Candidate Search scan reading

**1. Workflow or agent?** workflow `[BAA p.104]`
   Justification `[BAA p.115]`: the pathway is fixed (text reader finds no text → page count → one call with the PDF →
   validate → the same save step as any resume), so neither (a) nor (b) applies. No tools, no loop.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: no prior path exists. The deterministic alternative
   is an OCR library, which this repo does not have and CLAUDE.md does not let a task add unasked. The deterministic
   steps still run first and last: only files with no text layer get here, and the typed-out text goes through the
   same "is it a resume?" rules. Measured on the owner's scans: 2 of 2 one-page scans read with contacts found, about
   ₹0.06 and 3.5 to 6.5 s each.

**2. Context** `[BAA p.112]`
   The PDF's pages and nothing else: not the file name, not the sheet, not other resumes. It does not know what the
   text will be used for beyond "a recruitment team".

**3. Cost of a false positive** `[BAA p.112]`
   Low to medium. A mistyped word lands in searchable text HR can open the original against. The costly case is a
   wrong digit in an email or phone linking the file to the wrong candidate: the prompt forbids guessing those
   (`[unclear]` instead, which matches no one), the match is by exact key, and HR can detach. By L10 the fast tier →
   **Claude Haiku 5.5**, backup **Claude Sonnet 5.5** (job `candidate_extract`), effort low.

**4. Tools** — none. The model fills a JSON shape; the code executes.
   | tool | when-not-to-use reviewed `[BAA p.107]` | errors as text `[BAA p.94]` | args validated `[BAA p.93]` | MCP `[BAA p.106]` |
   |---|---|---|---|---|
   | (none: structured output only) | N/A | N/A: JSON-schema output, re-validated with zod; a bad reply goes to the next Claude model, then the file waits for the next run (3 tries, then "failed") | yes (`parseScanReply`; under 40 characters counts as nothing readable) | N/A |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (10). Explicit no-skip clause: yes. Single-shot tone example: yes (one page → one
   reply). Never-invent rule: yes (steps 6 and 7). Pages-are-data rule: yes (step 8). Terminal state written to data:
   the file row's `text_status` (`ready` / `unreadable` / `failed`, or `status` `rejected` / `other`), `resume_text`,
   `scan_model`, `scan_tokens_in` / `scan_tokens_out`.

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat? Each scan is read once; the same file uploaded again is skipped by its hash → no write
   tool.

**7. Multi-agent?** `[BAA p.116]` Its own prompt and call, apart from the details reader: different input (pictures,
   not text), different failure mode, and it must not see what the details reader is told to extract (per-task
   model). It shares the Control Center job so HR has one dropdown for "reading resumes".

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: per-file status, tries and reason on the row; a server log line per scan; a busy model pauses the run;
   stale claims recover after 10 min; the page-count gate and the minimum-time gate are tested.
   Quality assurance (rubric) `[BAA pp.96–98]`: **NOT BUILT.** The live check above was read by hand against the
   originals (2 files). Proxy later: scans whose text has `[unclear]`, and scans HR re-attaches to another candidate.
   Tool interaction `[BAA p.95]`: N/A (no tools). Call count fixed: 1 per scan (+ the backup model on failure).
   Agent efficiency `[BAA p.119]`: one call per scan, at most 6 pages, output capped at 12,000 tokens; **tokens are
   recorded per call** on the row, so ₹ per scan is a query.

**9. Trace** `[BAA pp.119–120]`
   Run telemetry: the file row (status, tries, error, model, tokens) and server logs; not the `backend/lib/agents`
   runtime. Ad-hoc testing `[BAA p.116]`: PGlite integration tests with a scripted model
   (`tests/candidates/resume-scans.test.ts`) and the live check on the owner's real scans before any upload uses it.

**10. Laws knowingly violated, and why**
   - **L2**: no head-to-head against an OCR path; none exists here and adding one was not asked for.
   - **L6 / L5 quality axis**: no rubric grader; two scans read by hand is the only quality evidence so far.

## Architecture

```
Excel / CSV ─► parse-sheet.ts (header matching, normalize.ts) ─► import.ts (dedupe by email / phone, new / replace / merge)
            ─► candidates (person) + candidate_applications (record) + candidate_sheet_rows (raw, audit)
            ─► indexing.ts (Gemini or Jina per EMBEDDING_PROVIDER, 768 dims, in the background: cron every minute + after upload)

Query ─► query-spec.ts (LLM → validated JSON: must / prefer / keywords)
      ─► hybrid_search_candidates() SQL: must-have filters → structured + keyword (FTS) + meaning (pgvector) → RRF
      ─► rerank.ts (LLM evidence-only scores + code-computed location / notice / salary) → top N
      ─► candidate_search_logs

Filter panel ─► filter-search.ts: filters on the candidate_records view, no AI and no embedding, no migration
   Rank with AI ─► search.ts rankFiltered: the first 45 in the visible order ─► rerank.ts ─► candidate_search_logs
   Paste a job description ─► query-spec.ts parseQuery ─► filters.ts filtersFromSpec ─► filters HR can change
   AI suggested keywords ─► keyword-suggest.ts: model proposes terms ─► shown at once ─► code counts each on the records

Resumes, phase 1 ─► ResumesView.tsx: folder picked in the browser ─► resume-pick.ts (which files are offered)
   ─► SHA-256 in the browser ─► POST /api/candidates/resumes (resumes.ts: upload links, duplicates skipped)
   ─► bytes straight to the private bucket candidate-resumes ─► /confirm (object checked) ─► candidate_resume_files
   list · summary · export (Excel, exceljs) · manifest + links (ZIP built in the browser, zip-store.ts) · open · delete

Resumes, phase 2 ─► resume-text.ts (cron /api/cron/candidate-indexing + after an upload): claim files ─► download ─► text
   ─► emails / phones ─► link to candidates.email_key / phone_key ─► candidate_resume_files.candidate_id + match_reason
   sheet import / record edit ─► linkUnmatched (existing files ─► new candidates)
   candidate_filter_records.has_resume ─► "Resume on file" filter, the Resume tag; PATCH /api/candidates/resumes/[id] attaches / detaches
   GET /api/candidates/resumes/[id]?inline=1 ─► PDF: the browser's viewer; .docx: mammoth page

Resumes, phase 4 ─► resume-extract.ts (same cron, after the text; after an upload; the page's nudge): claim files whose
   text is read ─► mask contacts ─► job candidate_extract (Haiku 5.5) ─► zod ─► applyExtraction: empty candidate fields,
   skills merged, summary + resume_text; unmatched ─► createRecord (source "Resume") + file linked 'resume'
   ─► refreshSearchText (summary + skills in search_text ─► re-embedded) ─► candidate_filter_records: skills, resume_fts
```

`POST /api/candidates/search` (the plain-English search with hybrid retrieval) stays in place and tested, but the screen no longer calls it.

- **One record = one retrieval unit** (one Excel row, never chunked). Its search text (`profile.ts`) holds no email,
  phone or salary.
- **Numbers are filtered in SQL, never by similarity.** A record missing a value that a must-have filters on is excluded.
- **Records vs people**: a person (deduplicated by valid email, then valid phone, per organisation) can have several
  records (sheets / roles). Name, contact, company, designation, location and total experience belong to the person;
  role, source, date, relevant experience, notice, salaries, remark and status belong to the record.
- **Replace** imports the new sheet first and soft-deletes the old one in the same transaction
  (`candidate_finish_sheet`), so a failed import never loses the old sheet. **Merge** updates the record with the same
  person + role in that sheet, adds the rest, and deletes nothing.
- **Two kinds of row problem** (`normalize.ts`, `FIXED_PREFIX`): an *issue* needs review and counts as flagged; a
  *note* (stored as `Fixed: …`) is a routine reading applied automatically and only shown. Automatic: "30 in hand" =
  ₹30,000; lakh / LPA = per year ÷ 12 (flagged under 1.5 lakh); "30% Hike" = current in-hand + 30%; "40 ctc" read as
  ₹40,000 with a CTC note; a last working day ("21st july - lwd", or an Excel date) = days from the sourcing date;
  "immedaite" = immediate; ranges; "a@@gmail.com" repaired; two phone numbers → the first, the rest in the remark;
  "Negotiable" / "As per company norms" / words in a number column → empty value, text appended to the remark (the
  status still comes from the remark as written). On the owner's 210-row sheet this took flagged rows from 94 to 9.
- **AI fix** (`ai-fix.ts`, spec below). Owner 2026-12-16: "i want ai to handle all this. i dont want to manually keep
  clicking or marking." Right after an upload the server runs it over every flagged row (`autoFixSheet`, 3 batches of
  15 at a time, stops starting batches after 200 s, never fails the upload), and *Fix with AI* / *Fix all with AI* in
  View issues does the same for the rows asked (route `sheets/[id]/ai-fix/auto`). Every change that passes the checks
  is saved at once through `updateRecord`; a row whose every issue the AI answered is closed as
  `Fixed: … (fixed automatically by AI)`; a row with something it could not fix stays in Needs review with what it said.
  The older approve-each-change path (`proposeFixes` + `applyFixes`, route `ai-fix/apply`) remains in the code.
  Previously: suggestions were shown as current → proposed with a reason; HR ticked what to keep and applied. Applying saves through `updateRecord` (same validation as a hand edit), rewrites the row's issues as
  `Fixed: … (AI fix approved by HR)` and recounts the sheet's flagged rows (`candidate_resolve_row_issues`). *Mark
  reviewed* resolves a row without changing it.
- **Permanent delete** runs in one SQL transaction each (`candidate_purge_sheet`, `candidate_purge_records`,
  `candidate_purge_org`, migration `20261103000001`). A person is erased only when no record of theirs is left.
- **Background preparation** (`indexing.ts`, migration `20261103000002`): the cron `/api/cron/candidate-indexing`
  (every minute, `vercel.json`), a run right after an upload / edit, and a quiet nudge from the Sheets page every
  20 s while a sheet shows "Preparing". A per-organisation lease stops two runs embedding the same records. A busy,
  down or unconfigured service pauses that organisation for 1, 2, 5, then 10 minutes and retries; nothing is shown to
  HR. A record whose text the service rejects 3 times (one try per run) is set aside and still found by filters and
  keywords; changing its text clears that. State and the last error are in `candidate_index_state` and the server logs.
- **One model at a time**: records embedded with another model (the old Gemini ones) count as "waiting" and are
  re-embedded automatically; meaning search compares only vectors of the current model (`p_embedding_model`), so
  a half-finished switch never gives wrong matches. The HR Policy Assistant keeps its own Gemini embeddings.
- Every step degrades instead of failing: no parse → text-only search with a warning; no embedding → filters +
  keywords; no rerank → search order without a match %.
- The models are picked in the **Control Center** (Tech login → Control Centre → AI models → "Candidate Search"), like the
  Task Manager's jobs (owner 2026-11-02): `candidate_parse` (reading the search) and `candidate_rank` (ranking
  candidates), each a main model plus up to 3 backups from any text model in the catalog (Claude, Engy, Groq, Gemini).
  Default: Claude Opus 5.5. Saved in `task_manager_ai_models` (needs `20261102000004_candidate_search_ai_models.sql`).
  `backend/lib/candidates/models.ts` runs the chain: Claude models through the official SDK with JSON-schema output and
  an effort setting (`CLAUDE_API_KEY`, the key the Control Center checks), other models through the Task Manager's
  shared transport. The next model is tried on an error, a timeout or a reply in the wrong shape, within a time budget
  per step. Which model answered is logged (`parse_model`, `rank_model`). Embeddings are Gemini or Jina (Claude has none; see above).

## Files

| Area | Path |
|---|---|
| Migration (apply by hand) | `supabase/migrations/20261102000003_candidate_search.sql`, then `…000004_candidate_search_ai_models.sql`, then `20261103000001_candidate_search_purge_and_ai_fix.sql`. `20261106000002_candidate_search_suggest_job.sql` is needed only to save a different model for keyword suggestions. `20261107000001_candidate_search_resume_fields.sql` adds the resume fields and the `candidate_filter_records` view (the resume filters stay greyed out without it). `20261107000002_candidate_resume_files.sql` adds the resume files table, its summary function and the private bucket. `20261110000001_candidate_resume_links.sql` (phase 2) adds the text, contacts and candidate link columns and recreates `candidate_filter_records` with `has_resume`; apply it right after the two before it, and **do not re-run `20261107000001` afterwards** (it would try to drop that column and fail). `20261110000002_candidate_resume_rejects.sql` lets a row keep status `rejected` (a file removed as not a resume). `20261111000001_candidate_search_vector_index.sql` adds the HNSW index for meaning search (optional until the records grow; not run in tests, PGlite has no HNSW). `20261111000002_candidate_resume_extraction.sql`, then `20261111000003_candidate_resume_scans.sql`, then `20261111000004_candidate_inferred_fields.sql` (phase 4) adds skills, past companies, summary and resume text on candidates, the reading state and tokens on the files, the `candidate_extract` job, 'other' files, and recreates the view again (**never re-run `20261107000001` or `20261110000001` after it**). The Resumes view answers "needs a database update first" until the resume migrations are applied. `20261115000002_recruitment_positions_actions_blacklist.sql` (owner 2026-11-15, Recruitment step 4) adds the "Others" status, the blacklist columns, positions, position members, the insert-only history and recreates the view with `blacklisted` (**never re-run `20261107000001`, `20261110000001` or `20261111000002` after it**); until it is applied, blacklisting and the history answer "needs a database update first" and searches run as before |
| Server logic | `backend/lib/candidates/` |
| API | `app/api/candidates/` |
| UI | `frontend/components/candidates/` |
| Tests | `tests/candidates/` (`npm run test:candidates`) |

## Agent Spec — Candidate Search (query understanding + ranking)

**1. Workflow or agent?** workflow `[BAA p.104]`
   Justification `[BAA p.115]`: the pathway is known ahead of time (understand → filter → retrieve → rank), so an agent
   is not justified under (a) or (b); a workflow lets us bake in early exits and fallbacks `[BAA p.104]`.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: no prior path exists. The plan is to compare
   (1) SQL-only, (2) hybrid retrieval, (3) hybrid + rerank on the same labelled query set once HR supplies it (§8).

**2. Context** `[BAA p.112]`
   The parser sees only the request (or, from 2026-11-15, the text of a pasted or uploaded job description, up to
   20,000 characters) and today's date. The ranker sees the request, the parsed summary and up to 45 records as work
   facts under short ids (c1…). Neither sees names, email or phone.

**3. Cost of a false positive** `[BAA p.112]`
   Low, because every result is reviewed by HR and nothing is sent, rejected or contacted automatically; must-have
   filters are enforced in SQL, not by the model. By L10 a smaller tier would do, but the owner chose Claude
   (2026-11-02): default Claude Opus 5.5 with effort kept low / medium. The Tech team can switch either step to a
   cheaper model (and set backups) in the Control Center; do that once the eval in §8 exists.

**4. Tools** — none. The models fill a JSON shape; the code executes. The model never writes SQL.
   | tool | when-not-to-use reviewed `[BAA p.107]` | errors as text `[BAA p.94]` | args validated `[BAA p.93]` | MCP `[BAA p.106]` |
   |---|---|---|---|---|
   | (none: structured output only) | N/A | N/A: JSON-schema output, re-validated with zod; invalid keys dropped, failures fall back | yes (schema + zod, `query-spec.ts`, `rerank.ts`) | N/A |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (both prompts; the parse prompt has 13 steps from 2026-11-15: skill groups, name
   spellings and conflicts were added for job descriptions). Explicit no-skip clause: yes. Single-shot tone example:
   yes (one request → spec, plus one shortened JD → spec with a skill group and a conflict; one record → scored entry).
   The model never resolves a contradiction in a JD: it reports it, and a person picks `[BAA p.105]` (spelled out,
   because a model "helpfully" choosing one range is the obvious wrong move). Terminal state written to data:
   `candidate_search_logs` row per search (`ai_parsed`, `ai_ranked`, spec, result ids, per-step ms).

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat? Partly (similar role searches), but no write tool ships now: the gain only appears
   once enough repeated work accumulates `[BAA p.103]`, and there is no labelled data yet to show it pays. → no write tool.

**7. Multi-agent?** `[BAA p.116]` Two separate calls with different context and failure modes (parse vs rank), so each
   prompt can change without regressing the other — the per-task split the book describes `[BAA p.116]`.

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: per-step latency logged (`parse_ms`, `retrieve_ms`, `rerank_ms`, `total_ms`); provider failures fall back
   and are visible as `ai_parsed` / `ai_ranked` = false.
   Quality assurance (rubric) `[BAA pp.96–98]`: **NOT BUILT.** When built, the grader must be a non-Claude family
   (e.g. Gemini) per L6, since the agent is now Claude. Needs 30–50 real HR queries with recruiter-labelled
   relevant candidates; then Precision@10, Recall@10, nDCG@10, MRR, constraint-violation rate (the last is 0 by
   construction for must-haves, verified in `tests/candidates/migration.test.ts`).
   Tool interaction `[BAA p.95]`: N/A (no tools). Call count is fixed: 1 parse + 1 rank (+ backups on failure).
   Agent efficiency `[BAA p.119]`: two calls per search; ranking prompt is capped at 45 records. Token counts are not
   recorded yet (`response.usage` is available in `claude.ts` and is the place to add it).

**9. Trace** `[BAA pp.119–120]`
   Run telemetry: `candidate_search_logs` (not the `backend/lib/agents` runtime). Ad-hoc testing before scale
   `[BAA p.116]`: unit + PGlite integration tests with scripted model replies; **no live-model run yet** (needs the
   migration applied and real data).

**10. Laws knowingly violated, and why**
   - **L6 / L5 quality axis**: no rubric grader yet — blocked on HR's labelled query set. Do not call this module
     "evaluated" until it exists.
   - **L14 (full traceability)**: per-search log only; no per-call token trace yet (`claude.ts` has `response.usage`).
   - **L2**: the A/B (SQL-only vs hybrid vs hybrid + rerank) is designed but not run — same blocker as L6.

## Agent Spec — Candidate Search AI fix (flagged sheet rows)

**1. Workflow or agent?** workflow `[BAA p.104]`
   Justification `[BAA p.115]`: the pathway is fixed (read row → suggest values → code validates → save; HR's approval
   step was removed by the owner on 2026-12-16),
   so neither (a) nor (b) applies. One structured call per batch; no tools, no loop.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: the deterministic path is the cleaning rules in
   `normalize.ts`, and it runs first. The AI only sees what the rules left as "needs review" (9 of 210 rows on the
   owner's sheet). No A/B on accuracy yet: the HR approval rate logged per call (below) is the first measurement.

**2. Context** `[BAA p.112]`
   Per row: the "needs review" issues, the cells as typed (minus the name and serial number; email / phone only when
   the issue is about them), and the values saved now. Not the candidate's name, other rows, or the search.

**3. Cost of a false positive** `[BAA p.112]`
   Medium since 2026-12-16: changes are saved without HR's tick. Kept low by code: only the 15 allowed fields, every
   value re-validated as a hand edit, a cell that is annual / unclear is never turned into a number unless the row
   states that value outright (`statesAmount`, or a clean reading of another cell), the name is never changed, and a
   row is closed only when the AI listed nothing it could not fix. Every saved change is logged. By L10 a
   faster, cheaper tier fits → default **Claude Haiku 5.5**, backup **Claude Sonnet 5.5** (Control Center job
   `candidate_fix`, changeable there), effort low.

**4. Tools** — none. The model fills a JSON shape; the code converts and validates.
   | tool | when-not-to-use reviewed `[BAA p.107]` | errors as text `[BAA p.94]` | args validated `[BAA p.93]` | MCP `[BAA p.106]` |
   |---|---|---|---|---|
   | (none: structured output only) | N/A | N/A: JSON-schema output (field is an enum of the 15 allowed fields; annual CTC added 2026-12-16), re-validated with zod + `validateInput`; invalid, unchanged or unknown-row suggestions are dropped, not errors | yes (`checkChange`, `convertValue`) | N/A |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (5). The prompt says values are saved with no person checking, and that lakh / LPA
   amounts go to annual CTC, not in-hand. Explicit no-skip clause: yes. Single-shot example: yes (a shifted-columns row → two
   changes). Never-invent / never-change-name rules: yes. Terminal state written to data: `candidate_fix_logs` row per
   call; on apply, the row's issues become `Fixed: … (AI fix approved by HR)` and the log gets `accepted_count`,
   `rejected_count`, `applied_at`.

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat? Partly (the same typing habits recur across sheets), but the repeating cases are better
   served by adding a rule to `normalize.ts` (deterministic, free). → no write tool.

**7. Multi-agent?** `[BAA p.116]` Its own Control Center job and prompt, apart from search parse / rank: different
   context and failure mode, and a different model tier (per-task model).

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: `fix_ms` and `error` per call in `candidate_fix_logs`; the model chain falls back on error / timeout / bad
   shape (`models.ts`).
   Quality assurance (rubric) `[BAA pp.96–98]`: **NOT BUILT.** Since 2026-12-16 there is no HR acceptance rate for the
   automatic path (`accepted_count` = changes saved, `rejected_count` = 0); only `cannot_fix_count` and later hand edits
   of the same records show quality. A rubric grader must be a non-Claude family (L6).
   Tool interaction `[BAA p.95]`: N/A (no tools). Call count fixed: 1 per batch of ≤ 15 rows (+ backups on failure).
   Agent efficiency `[BAA p.119]`: one call per batch; tokens are not recorded (same gap as search, see L14 below).

**9. Trace** `[BAA pp.119–120]`
   Run telemetry: `candidate_fix_logs` (rows asked, model, suggestions, time, error, what HR accepted). Ad-hoc testing:
   PGlite integration tests with a scripted model (`tests/candidates/purge-ai-fix.test.ts`); **no live-model run yet**
   (needs migration `20261103000001` applied).

**10. Laws knowingly violated, and why**
   - **L6 / L5 quality axis**: no rubric grader, and since 2026-12-16 no HR approve / reject signal either (owner chose
     automation over the approval step). Accepted risk: a wrong but valid value can be saved; it is logged and editable.
   - **L14**: no per-call token count (`models.ts` does not return `usage` yet).
   - **L2**: no A/B against an alternative; the deterministic rules run first and the AI only handles their leftovers.

## Agent Spec — Candidate Search keyword suggestions

**1. Workflow or agent?** workflow `[BAA p.104]`
   Justification `[BAA p.115]`: the pathway is fixed (read keywords → propose terms → show them → code counts each on
   the records → HR picks), so neither (a) nor (b) applies. One structured call; no tools, no loop.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: the deterministic path is the job titles beside the
   keyword on the records, and it runs when no model answers. No A/B yet: which of the two HR clicks more is not
   recorded, so L2 is listed below.

**2. Context** `[BAA p.112]`
   Only the keywords already in the search. A keyword that looks like a phone number or email is dropped first (search
   finds people by those). A typed name cannot be told from a skill, so it would be sent as a keyword.

**3. Cost of a false positive** `[BAA p.112]`
   Low: a wrong term is only an offer and HR chooses what to use. Since 2026-11-11 code no longer drops a term found
   on no record; it shows how many records carry it (change note below). By L10
   a fast tier fits, and the panel shows while HR types → default **Claude Haiku 5.5** (Control Center job
   `candidate_suggest`), effort low.

**4. Tools** — none. The model fills a JSON shape; the code decides what is shown.
   | tool | when-not-to-use reviewed `[BAA p.107]` | errors as text `[BAA p.94]` | args validated `[BAA p.93]` | MCP `[BAA p.106]` |
   |---|---|---|---|---|
   | (none: structured output only) | N/A | N/A: JSON-schema output, re-validated with zod; a bad reply goes to the next model, then the fallback | yes (`parseSuggestReply`) | N/A |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (5). Explicit no-skip clause: yes. Single-shot example: yes (one keyword → terms). A rule
   against terms naming a person, gender, age, religion or caste: yes. Terminal state written to data: not to a table;
   a server log line per call (see 9).

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat? Yes (the same keywords recur), and an in-process cache answers repeats for six hours per
   keyword set (all organisations together: the terms come from the keywords alone), keeping only the model's answers. That is a cache of results, not a learning store → no
   write tool `[BAA p.101]`.

**7. Multi-agent?** `[BAA p.116]` Its own Control Center job and prompt, apart from parse / rank / fix: different context
   and a different model tier (per-task model).

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: a server log line per call (terms offered, model, ms); the chain falls back on error, timeout or
   bad shape (`models.ts`), then to the records.
   Quality assurance (rubric) `[BAA pp.96–98]`: **NOT BUILT.** A proxy can be read off the page: the share of offered
   terms with a count above 0 (no longer in the log since 2026-11-11). A rubric grader must be a non-Claude family (L6).
   Tool interaction `[BAA p.95]`: N/A (no tools). Call count fixed: 1 per new keyword set (+ backups on failure).
   Agent efficiency `[BAA p.119]`: one call per new keyword set; the cache makes a repeat free. Tokens are not recorded
   (same gap as search, see L14 below).

**9. Trace** `[BAA pp.119–120]`
   Run telemetry: server log only, because a table would need a migration for a low-stakes step. Ad-hoc testing
   `[BAA p.116]`: PGlite integration tests with a scripted model (`tests/candidates/filter-search.test.ts`); **no
   live-model run yet**.

**10. Laws knowingly violated, and why**
   - **L6 / L5 quality axis**: no rubric grader; a wrong suggestion costs one ignored pill.
   - **L14**: no per-call token count and no table row, only a log line (`models.ts` does not return `usage` yet).
   - **L2**: no A/B against the record-based fallback; it needs click data the page does not record yet.

## Agent Spec change — keyword suggestions shown before they are counted (2026-11-11)

Same job (`candidate_suggest`), same prompt, same JSON shape, same model tier, same context (the keywords only)
`[BAA p.112]`. What changed is what the code does with the answer.

- **Before**: the model's terms were checked against the records and every term not found was dropped before anything
  was shown. In the server log that was 1.2 to 3.1 s per keyword set, with 0 to 2 of 16 terms kept on the owner's
  database of about 50 resumes: slow and nearly empty.
- **Now**: `suggestKeywords` returns every term (at most `SUGGEST_MAX`, 16) with `count: null`; the page shows them, then
  asks `countKeywords` (the same route, body `{ count: [...] }`, at most `SUGGEST_COUNT_MAX`, 20), which counts each term
  exactly as the list would match it as the only keyword. The page also asks ahead while a keyword is being typed.
- **Guardrail given up, knowingly (owner's request)**: "a click can never empty the results". A term on no record can
  now be clicked; alone or starred it shows no one. The count beside it (0) says so before the click. In L15's terms
  the code check went from a gate to a label; the code still removes duplicates, the keywords already searched and
  anything that looks like a phone number or email.
- **Cost** `[BAA p.119]`: asking ahead means a slowly typed keyword can cost two or three small calls instead of one,
  and each shown set costs one more request for the counts (no model). The per-person limit on the route went from 30
  to 90 requests a minute to make room. The model's answer is now cached for every organisation together, which is
  safe only because nothing of an organisation goes into the call; the record-based fallback is never cached.
- **Laws knowingly violated**: the three in the spec above (L6 / L5 quality, L14, L2), unchanged. One thing got weaker
  on the system axis of L5: the log line no longer carries the share of terms found on the records.
- **Tested** `[BAA p.116]`: PGlite tests with a scripted model in `tests/candidates/filter-search.test.ts` (every term
  offered, uncounted; the cap; the cache shared between organisations; counts equal to the list's own totals; counts
  scoped to the organisation; no phone number or email counted). **No live-model run.**

## Agent Spec change — ranking from the filter panel (2026-11-06)

The ranker's prompt, reply shape and model job (`candidate_rank`) are unchanged; only where its records come from is new.
`rankFiltered` hands it the first 45 filtered records in the order HR sees them, with no parse call and no embedding, so
line 1 of the Candidate Search spec still holds as a fixed workflow `[BAA p.104]`, one step shorter.
- **Context** `[BAA p.112]`: unchanged. Up to 45 records as work facts under short ids; no name, email or phone
  (asserted in `filter-search.test.ts`).
- **Cost of a false positive** `[BAA p.112]`: unchanged. HR reviews everything; must-haves are enforced by the filters.
- **Evaluation** `[BAA pp.118–119]`: logged in `candidate_search_logs` with `ai_parsed` false and `parse_ms` 0. Same gaps
  as above (no rubric, no tokens).
- **Limit**: with more than 45 matches, the ranker sees only the first 45 in the current order, and the page says so.
- **Laws knowingly violated**: as for Candidate Search (L6 / L5, L14, L2). Added to L2: filter order versus hybrid
  retrieval as the source of the ranking pool has not been compared.

`POST /api/candidates/understand` calls the existing parser unchanged, so that spec stands. Its one gap: the parser has no
"exclude these words" output, so a job description fills everything except Exclude.

## Agent Spec change — the ranker sees what the resume says (2026-11-17)

Owner, on a result whose "Check" said "Python and OpenCV not stated" while both were in the resume: "yes go ahead with
the fix". The ranker only ever saw ten record fields, so anything that lived in the resume or the skills was "not
stated" to it, and role fit was judged from a job title alone.
- **Workflow or agent?** unchanged: one fixed ranking call `[BAA p.104]`; same job (`candidate_rank`), model, reply
  shape and weights.
- **Context** `[BAA p.112]`: each record line now also carries, when present, the skills (first 20), up to 3 past
  roles, education and institute, industry, the resume summary (300 characters, with the person's name, emails and
  phone numbers taken out by `scrubPersonal`) and the search keywords found with where (record, resume, both). Still
  no name, email or phone (asserted in `search-logic.test.ts`).
- **Prompt** `[BAA pp.105, 114]`: still numbered steps with the no-skip clause; steps 1, 3 and 4 name the new facts, and
  step 5 says a skill listed under skills or keywords found is stated and must never be reported missing. The
  single-shot example gains skills and keywords found.
- **Cost of a false positive** `[BAA p.112]`: unchanged (HR reviews every result; must-haves are SQL filters). The
  wrong "not stated" this fixes was a false negative that pushed good resumes down.
- **Agent efficiency** `[BAA p.119]`: a record line grows by roughly 100–150 tokens, so up to about 6,000 more input
  tokens for a 45-record ranking. Output is unchanged. Still not measured per call (L14 gap below).
- **Evaluation** `[BAA pp.118–119]`: unit tests on the record line and the name scrub; no live-model before / after run
  yet, so the change in scores is not measured.
- **Limit**: the plain-English search path (`search.ts`, hybrid retrieval) loads records without the resume fields, so
  there the ranker still sees the record fields only; "Rank with AI" on the filter panel gets everything.
- **Laws knowingly violated** `[BAA p.118]`: as for Candidate Search (L6 / L5, L14, L2).

## Agent Spec change — rank against a JD, the office as a preference (2026-12-16)

Owner: "the current AI ranking module is rigged… if i give u the JD and 100 candidates, you will rank it perfectly. but
in my system it will fail to match you", then "use the legal executive position and run the tests yourself", then "Yes,
fix those first". The test: HR's real ranking of the 74 candidates sourced for Legal Executive (HO), 2026-12-16, against
a hand ranking of the 74 full resumes made before the system's output was read. The ranking was reproduced with the
same prompt and model (Sonnet 5.5) and matched production's own order (Spearman 0.97 and 0.96 in the two groups).
- **Finding 1**: HR ranked with no JD loaded, so the ranker's whole brief was "Candidates, resume sourced for: Legal
  Executive (HO).", which every record in the list matches. 4 of the hand top 10 were in its top 10; Spearman 0.68.
  The same ranker given the position's JD: 6 of 10, all 10 hand-shortlisted in its top 20, Spearman 0.84.
- **Finding 2**: the JD reader put the office ("Lower Parel") in `must.locations`, a filter on where the *candidate*
  lives, so the position's own filters returned 0 candidates.
- **Change 1 (workflow, no prompt change)** `[BAA p.104]`: "Rank with AI" with no JD in the search opens "Rank against
  which job?" (`RankJdDialog.tsx`): the open positions, the likeliest one picked from the search's role words
  (`likelyPosition`, nothing picked on a tie), "Rank against this position" or "Rank without a JD". The chosen
  position's JD becomes the ranking query and its preferences are added under HR's own; HR's filters are not touched.
- **Change 1 withdrawn by the owner, 2026-12-17** `[BAA p.104]`: no pop-up. "Rank with AI" ranks straight away against
  the JD already in the search (pasted, or loaded with a position picked in "Search for"); with none it ranks against
  the filters, as before Change 1. No position is guessed. `RankJdDialog.tsx` and `likelyPosition` were removed.
  Known consequence (Finding 1): a search with no JD loaded ranks less accurately; HR loads the position to avoid it.
- **Change 2 (parse prompt, step 5)** `[BAA pp.105, 114]`: in a JD, the place of work goes in `prefer.locations` with its
  city ("Lower Parel" = ["Lower Parel", "Mumbai"]); a must only when the JD says the candidate must already be based
  there. The single-shot JD example now shows the office under prefer. A preferred location never filters; it is the
  10 % location score in `deterministicScores`. Still numbered steps with the no-skip clause.
- **Context** `[BAA p.112]`: unchanged for both calls; no name, email or phone.
- **Cost of a false positive** `[BAA p.112]`: unchanged (HR reviews every result). Both changes cut false negatives:
  good resumes that were hidden or ranked low.
- **Evaluation** `[BAA pp.118–119]`: the Legal Executive set above is the first labelled set (74 candidates, a
  10-person shortlist). It is one role, labelled by Claude, not by HR, so it is a regression check, not the §8 rubric.
- **Not changed**: positions already saved keep the filters they were saved with (the Legal Executive position still
  requires Lower Parel until HR edits it); a JD that names two cities is still offered to HR as a conflict whose options
  set a filter.
- **Laws knowingly violated** `[BAA p.118]`: as for Candidate Search (L6 / L5, L14, L2).

## Agent Spec change — ranking against a JD: checklist, full resume, final comparison (2026-12-16)

Owner, on the remaining misses of the Legal Executive test: "yes go ahead do till 6, also for 6th instead of giving 45
first, do all the rankings and only then show all the results."
- **Workflow or agent?** still a fixed workflow `[BAA p.104]`, now with three model steps when a JD is given, each with
  its own fallback: (1) the JD read into a checklist of at most 8 requirements, must or preferred, plus the experience
  range and the kind of work it counts (`extractChecklist`, once per ranking, on group 1; the page sends it back with
  every other group so all groups are scored on the same list); (2) each group of 15 checked requirement by requirement
  (`CHECK_SYSTEM`); (3) the best 20 compared with each other (`compareFinalists`). Without a JD the old role / domain /
  experience prompt is unchanged. No checklist (model down) → the group falls back to that old prompt; no comparison →
  the first-pass order stays and the page says so.
- **Context** `[BAA p.112]`: each record now carries its whole resume text, up to 3,500 characters (2,500 in the final
  comparison), with emails and phone numbers masked as the resume reader masks them and the name taken out
  (`scrubResume`); the JD up to 8,000 characters. Still no name, email or phone (asserted in `jd-ranking.test.ts`).
  Groups went from 45 to 15 records (`RANK_POOL`) so the longer lines and per-requirement checks fit one call.
- **The model judges evidence; code computes the score** (L15 hybrid `[BAA p.121]`): per requirement yes / partly / no
  with a quote of at most 15 words, and the years of relevant work. Code turns that into "JD requirements" (musts count
  three times, partly half) and "Experience" against the JD's range from relevant years only (a past career in another
  field no longer counts; over the maximum loses 15 points a year, never under 40), then the 65 / 25 / 10 / 10 / 5
  weights with location, notice and salary. The card's reasons are the evidence quotes; "missing" is the requirements
  not shown, musts first.
- **Location** (code): an area of the wanted city counts in full ("Kandivali West" for Mumbai), another city of the same
  metro area at 75 ("Dombivli, Thane"; `places.ts`, whole words, so Kharghar is not Khar). Unlisted places count only
  when they name the wanted place.
- **Starred keywords are soft when ranking against a JD** (`relaxStarred`): the starred chips are joined into one, so
  anyone with any of them is ranked and the checklist scores what they lack. The list on screen is unchanged; the page
  says how many more were ranked, and asks again before ranking more than 500.
- **The page shows nothing until the end**: every group, then the comparison, then one list. The button counts the
  progress; Stop shows what was ranked so far without the comparison.
- **Prompt** `[BAA pp.105, 114]`: all three new prompts have numbered steps, the no-skip clause and one worked example.
- **Model** `[BAA p.112]`: all three steps run on the existing job `candidate_rank` (same chain, same keys); its hint in
  `aiCatalog.ts` says so. No new job, so no migration. L10's per-task split is knowingly not taken: the Tech team
  changes the whole ranking's model at once.
- **Agent efficiency** `[BAA p.119]`: per 15 records about 15-20k input tokens and 3-5k output, plus one checklist call
  and one comparison call per ranking. A list of 74 is 5 groups instead of 2, run 4 at a time. Not measured live yet;
  the confirmation's estimate assumes 60 s a group.
- **Evaluation** `[BAA pp.118–119]`: unit tests in `jd-ranking.test.ts`; the Legal Executive set re-run offline with
  the same prompts (results in the PR / conversation). Still one role, labelled by Claude, not HR.
- **Laws knowingly violated** `[BAA p.118]`: as for Candidate Search (L6 / L5, L14, L2), and L10 as above.
- **Final comparison switched off** (owner, same day, "Switch it off"): re-run offline on the Legal Executive set, the
  first pass put 8 of the hand top 10 in its top 10 (Spearman 0.81); the comparison of the best 20 made it 7 (0.80),
  pulling three weaker candidates up and the hand #2 down to #20, and averaging both orders did not help. The page's
  `FINAL_COMPARE` is 0, so it shows the first-pass order; `compareFinalists` and the route's `compare` request stay for
  a later try (a richer prompt, or a grader from another family).

## Search results in pages of 50 (2026-12-16)

Owner: "instead of continuous scrolling, i want it divided in pages(pagination) 50 on each then move to next page. also when Ai
ranks it, i want all the candidates to be ranked not just ones displayed." The list no longer loads more on scroll or
with "Show more": Previous, page numbers (first, last and the ones around the page on screen) and Next sit under it,
the bar says "Showing 51–100 of N", and a new page replaces the list and scrolls back to its top. The plain list asks
the server for one page at a time; Rank with AI still ranks everyone that matches, and its result (all in the browser)
is cut into the same pages, starting at page 1, with "Ranked all N by AI". Ticks survive a page change; "Select all on
this page" ticks only the page on screen. Covered by `tests/candidates/search-rank-all.browser.test.mjs`.

## The exact reason on a ranked card (2026-12-16)

Owner: "for the ranked candidate, i want the exact reason why it was ranked so ... displayed at same place it displays
today, i dont want any additional things added." Against a JD, the card's "Why it fits" line is now written in code
from the numbers that made the score (`scoreLine`: each criterion, its weight, and what it was scored on, e.g. "5 of 7
must-haves met, 1 partly"), not the AI's sentence, and it wraps instead of being cut to one line. "Why it fits" lists
every requirement met or partly met with its resume quote, and "Check" every one not shown, musts first, each marked
Must, Partly or Preferred (no cap of 3). The score bars and the rest of the card are unchanged; a ranking without a JD
keeps the AI's reasons and sentence.

## Known limits

- **The filter panel's keywords and Exclude see only sheet data** (name, contact details, company, designation, location,
  role, source, remark). A starred keyword hides anyone whose row does not say it, until resumes are added.
- The filter panel uses "contains" matching, not word forms: `manager` finds `Senior Manager`, `lease` does not find
  `leasing`. It also matches inside words: the keyword `MBA` finds everyone in **Mumbai**. For qualifications use the
  Education filter (exact), not a keyword.
- The resume fields (education, industry, skills) are filled by the details reader (phase 4) and can be corrected in
  the edit form (redesign, phase 1). A candidate with no resume has them only if someone types them in.
- **Resumes, phase 2**: a resume whose text cannot be read (an old `.doc`; a scan the scan reader gave up on) is only linked by hand. A resume that
  carries only an email or phone not on the sheet row (a personal address instead of the one HR noted) is not linked
  either; the panel's Attach fixes it. Matching is by exact key, so a candidate whose row has no email and no phone can
  only be attached by hand. Text reading runs ~20 s per cron minute plus a burst after each upload, so a few thousand
  files take a couple of hours to be read; the Resumes list shows "Reading soon" meanwhile. The Candidates tab does not
  show the Resume tag (it reads the plain `candidate_records` view); Search and the panel do.
- **Scanned resumes**: a scan is typed out by a model, so a poor photo or handwriting can come back with `[unclear]`
  words; an unclear email or phone means no automatic match (attach by hand). Scans over 6 pages are not read. The
  list does not mark which resumes were typed out from a scan (the row's `scan_model` does). The email and phone on a
  scan are sent to the model unmasked. About 3 scans a minute are read in the background, so a few hundred take a
  couple of hours. A kept "other document" opens and downloads but cannot be attached to a candidate yet.
- **Source folder**: a web page is told a folder's name, never its path on the disk, so the row shows "Downloads",
  not "C:\Users\…\Downloads". Keeping the folder needs the File System Access API: Chrome and Edge have it; Firefox
  and Safari do not; Brave ships with it switched off (`brave://flags`, "File System Access API"), and the page says
  so. Without it, and whenever no source folder is set, the ordinary folder window opens on every upload. **Downloads
  itself can never be the source folder** (the browser refuses it); only a folder inside it can. On a new visit the browser asks once whether the
  page may read the folder unless the person chose "Allow on every visit". The folder is remembered per browser
  profile, so each laptop chooses its own once.
- **View issues in the background**: the work runs in the browser tab. It goes on when the box is closed and while HR
  moves around the app, and stops if the tab is refreshed or closed (the browser asks first). What was already saved
  stays saved; AI suggestions not yet applied are lost with the tab and have to be asked for again. One job per sheet
  at a time. Surviving a closed browser would need a server-side job with its own table (not built).
- **Meaning search is off** (2026-11-12): every section of this document that describes embeddings, background
  indexing and the "Preparing" bar describes what happens only with `CANDIDATE_MEANING_INDEX=on`. Before turning it on
  for real use, give the embedding key a paid quota: the free one does not cover a 3,000-row sheet, and that key is
  shared with the HR Policy Assistant.
- **Uploading at volume**: the largest real run so far is 50 files from one laptop. Several people uploading
  thousands of files at once is designed for (files go straight to storage, duplicates are skipped, background runs
  claim their files in one step) but has not been run. Reading the details is the slow part: one model call per resume.
- **Suggested keywords**: a suggested term can be on no record (shown with 0). The counts arrive a moment after the
  terms; if that request fails the terms stay without numbers.
- **Redesign, second round**: a "worked out" total experience is the months the listed jobs cover, so it is too low
  when the resume leaves a job or its dates out, and a job with years only is counted from January to January. The
  "latest employer" may be one the person has since left. Both carry the mark, and Edit details corrects them. The
  quick view opens only on a row at least 1160 px wide. A resume from a design template can show its full text out
  of order (see the decision above).
- **Redesign, phase 1**: the candidate's workspace shows the resume's text, not its layout (see the decision above);
  "Open original" opens the file in a new tab. A keyword that matched only through word forms ("manage" for
  "managing") or only on the sheet row shows no resume lines on its card. Export to Excel covers the ticked candidates
  on screen, not every match. Call, WhatsApp and Email are plain links: nothing is logged. The uploader's name is the
  profile's name, so files uploaded before under a different spelling of it start "since your last upload" afresh
  (harmless: stored files are skipped), and two people sharing one login count as one uploader. A folder cannot be
  dropped on the page, only files; "Review a folder" reads a folder.
- **Resumes, phase 3**: "since the last upload" goes by the laptop's typed name, so a renamed laptop starts from this
  year again (harmless: stored files are skipped). The remembered folder is per browser profile, and the browser asks
  "allow reading?" on each new visit; that cannot be avoided. Only PDF / Word files up to three folders deep are read.
- **Resumes, phase 1**: the upload needs the tab open; a closed tab or a dropped connection means running it again
  (files already there are skipped). Old `.doc` (Word 97) files and scanned PDFs are stored, but the installed readers
  (`unpdf`, `mammoth`) cannot read their text, so phase 2 will list them as "couldn't read". Storage space is the real
  limit (Supabase free 1 GB, Pro 100 GB). The Open link in the Excel goes through the portal, so it needs an HR login.
  **Download all (ZIP)** is built in the browser: on Chrome / Edge it streams to a file chosen first (one save dialog);
  elsewhere it arrives in parts of up to 500 MB. More than 65,000 files or 3.5 GB also splits into parts. The list's
  date filter hides files with no download date (a file whose laptop date could not be read), like the blank-field rule.
- The typing dropdown counts from up to 1,000 rows per column per keystroke, so its counts are a guide on very large
  organisations. Spellings are not merged beyond case: "Thane" and "Thane West" are listed separately.
- Saving a different model for keyword suggestions needs migration `20261106000002`; without it they run on the default.
- No skills data yet (the Excel has none): matching leans on role, designation, organisation and remarks. Resume
  parsing is the next big quality jump.
- Permanent delete and Clear all need migration `20261103000001`; before it is applied they answer "needs a database
  update first". No automatic retention purge (deleted items stay in Show deleted until someone deletes them for good).
- The import summary and *View issues* split problems into "needs review" and "fixed automatically" only for uploads
  made after this change; older uploads show every old issue as "needs review" (they can be fixed with AI or marked
  reviewed).
- A **Merge** is not one database transaction (it runs as several REST writes). If it fails midway, part of the rows
  may be saved and the sheet shows "Last merge failed"; re-uploading with Merge again is safe. Edits that change both
  person and record fields are likewise two writes.
- Rate limits use the repo's in-memory limiter (per server instance), so on serverless they are soft.
- Backups are whatever the Control Center sets (none by default). If every model fails, times out or refuses, the
  search degrades (text-only search or search order without a match %) and says so. Claude's server-side refusal fallback needs a newer SDK than the
  installed 0.82 (dependency upgrades are out of scope).
- Search can take longer on Claude Opus 5.5 than on a fast model (the route allows 120 s; each step has a time budget: 35 s to read the search, 60 s to rank).
- Embedding needs the provider's key (`GEMINI_API_KEY` by default, `JINA_API_KEY` with `EMBEDDING_PROVIDER=jina`) and
  migration `20261103000002`. Without them, sheets stay at "Preparing" and the logs say why; search still works with
  filters and keywords. A key out of quota or credit (429 / 402 / 403) only pauses the work.
- Gemini's free-tier limits are not published (an unofficial figure is ~1,000 requests a day). The worker sends 50
  records per call, 2 s apart, and pauses on a 429, so a large sheet may take a day or more to be fully prepared;
  filters and keywords work meanwhile. Jina goes 100 per call, 0.6 s apart.
- The cron needs `CRON_SECRET` in the Vercel environment (the route refuses calls without it) and a plan that runs
  per-minute crons (the project already has several).
