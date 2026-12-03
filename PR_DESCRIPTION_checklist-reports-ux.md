fix(sop): report the vision scorer's real verdicts, and rework the checklist report UX

---

The checklist Reports screen showed numbers the vision scorer never produced, so a report could disagree with the audit that ran when the checklist was submitted. This makes the report say what the scorer actually decided, and reworks the two interactions that were hardest to use.

## Report parity

| Where | Before | After |
|---|---|---|
| Photo integrity card | Hardcoded `100/100 Verified · Hardware Sensor ✓ · UTC Monotonic ✓ · Screen Reflection None (0.0%) ✓ · EXIF Genuine Device ✓` for **every** area | The scorer's own injected `Timestamp & Anti-Spoofing` parameter: pass, fail or not checked, with its real reason |
| Area with no AI score | `92 / Excellent` with Unsplash stock photos | `—` / Not evaluated |
| Overall gauge | fell back to a demo `74` | `—`, plus an "n/N areas scored" coverage line |
| Category bars | counted unscored areas as `70` | excluded |
| Recent inspections | invented `85 / 90 / 78` | empty state |
| Parameters the AI never examined | listed as **Pass** | Not evaluated |
| Parameter with no number | borrowed the area score | `—` |
| Angle with no score | given `85` | Not scored |
| Pass mark | hardcoded `75` (and 70, and 90, inconsistently) | `checklist_property_settings.ai_scoring_threshold`, the same value `score-photo` applies at submit time |

None of the four "anti-spoofing" sub-checks exist in the pipeline. A photo the scorer had failed for an outdated watermark still displayed the green `100/100 Verified` badge.

`ai_pass`, `ai_needs_review`, `ai_reference_used` and `ai_analyzed_at` were never fetched. The report now carries the scorer's **Needs Review** state, so a step scoring 83 with a parameter the AI could not see is no longer shown as "Good". `ai_pass` is null on rows scored before that column existed, so the verdict falls back to threshold plus review state rather than reading null as a fail. Every column was checked against the live database before use, since this project's schema has drifted from `backend/db/migrations`.

AI insights no longer emit canned entries ("High Cleaning Compliance", "Afternoon Round Scheduled") that read as model output; they report checker-review load, integrity failures and coverage gaps instead.

## CAD and photo UX

- The hover card was pinned to the top-left corner whatever you hovered, covered the plan, and fell back to the *selected* area when the pointer left — so it never disappeared and swapped contents constantly. It is now anchored beside the hovered area, flips to stay in frame, and is `pointer-events: none` so it cannot steal its own hover. It carries only glanceable state; detail lives in the inspector.
- Map badges print the score instead of a ✓/! glyph, and areas are keyboard reachable (role, tabindex, Enter/Space, focus).
- `angle_mismatch` was missing from the match-status union, so a wrong-angle photo was silently treated as a pass. It now has its own verdict.
- The preview modal gained prev/next arrows, an "n of N" counter and ← / → navigation across an area's reference and submitted photos; Escape closes. Its marks toggle is derived from props rather than reset inside an effect.

## Also included

`locate-defect/route.ts`, which the "Show Marks" button calls, was untracked in the working tree; without it that button 404s on this branch. Its Groq fallback could never have run — `withProviderKeys` hands the callback an API key string, not a client, so `groqClient.chat` was a property access on a string. Fixed to match `score-photo` and `analyze-layout`.

## Verification

- Scoped `tsc` over these files and everything they import: passes.
- ESLint: no new errors; `CADFloorPlanViewport` went from 4 errors to 2, `ImagePreviewModal` from 1 to 0.
- **Not verified in a browser.** The dev preview sits behind a login I could not pass, so no one has clicked this UI yet. Worth exercising before merge.

## Known issue, not addressed here

`locate-defect` destructures `propertyId` and `completionId` and never uses them: it checks that the caller is signed in, but not that they have access to that property or completion. It also fetches an arbitrary `imageUrl` from the request body server-side. Left alone deliberately — CLAUDE.md says not to change access-control logic unasked — but it should be closed before this merges.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
