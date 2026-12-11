# Structural audit: December 2026

Branch: `claude/tender-mendel-cufiwj`. This is a read-only audit: no app code was changed.

## 1. Size

| Area | Files | Lines |
|---|---:|---:|
| `frontend/` (components, hooks, context) | 906 | ~325k |
| `backend/` (lib, services) | 775 | ~141k |
| `app/` (126 pages, 852 API routes) | 1010 | ~136k |
| `task-manager/` | 206 | ~44k |
| `supabase/` (migrations, functions) | 427 | ~42k |
| `tests/` | 319 | ~51k |
| **Total** | | **~800k** |

The line count alone doesn't break anything. What hurts is how the lines are packed:

- **84 files are over 1,000 lines and 16 are over 2,000.**
- `app/tickets/[ticketId]/page.tsx` has **5,003 lines in one component**, with 62 `useState` calls.
- `OrgAdminDashboard.tsx` (3,547 lines, 78 `useState`), `MasterAdminDashboard.tsx` (3,076) and
  `PropertyAdminDashboard.tsx` (2,535) share 180–280 identical lines with each other. That's copy-paste
  where shared widgets belong.
- `NotificationService.ts` (3,373), `WhatsAppEventProcessor.ts` (3,299) and `EmailService.ts` (2,070) are
  "god services" that every module edits, so they cause frequent merge conflicts.

## 2. Why things fail

### 2.0 Production build: passes
`npm run build` (Next 16.1.1, webpack, with dummy Supabase env values) **succeeds**: it compiles in
2.3 minutes, the TypeScript step passes, and all 434 pages generate. Notes from the log:
- `[Firebase Admin] Initialization error ... "project_id"` is printed 3 times while page data is collected.
  Firebase Admin initializes at import time and only logs the error, so push notifications silently don't
  work when that env var is missing or malformed.
- Webpack warns about `unpdf` (`import.meta` access) via `backend/lib/hr-assistant/extract-text.ts`.

So the app **builds**. The failures below are runtime bugs and quality gaps, not a broken build.

### 2.1 Project type-check fails (test files)
`tsc --noEmit` on the whole project reports **2 errors**, both in `tests/ticketing/pratiksha-review.test.ts:49` and `:60`.
The test passes `{ reason, question, sourceIds }` to `assessmentNote()`, but commit `9ad9ff2c` narrowed that
function's second parameter to `{ error?: string }`. `next build` only type-checks code the app imports, so
this doesn't block deploys. But the test is out of date with the code, and anyone running `tsc` sees red.

### 2.2 React hook misuse (real runtime crashes)
ESLint's `react-hooks/rules-of-hooks` reports 80 errors in 3 app files:

| File | Problem | Effect |
|---|---|---|
| `frontend/components/procurement/payment-urgency/NewTaskModal.tsx:26` | `if (!isOpen) return null;` comes **before** its `useState` calls | `PaymentUrgencyTrackerTab.tsx:345` always renders it. When `isOpen` goes from false to true, React throws *"Rendered more hooks than during the previous render"* and the tab crashes |
| `frontend/components/procurement/payment-urgency/TaskDetailsModal.tsx:28` | `if (!isOpen \|\| !task) return null;` before its hooks | Same crash when a task is opened |
| `app/tickets/[ticketId]/page.tsx:164` | Calls `router.replace("/")` and `return null` **before** 64 hooks | A navigation side effect during render, and the hook order changes between renders |

Fix pattern: call every hook first, then return early (or render the modal only with `{isOpen && <Modal/>}`).
Do the redirect in a `useEffect`, or in a server `page.tsx` that calls `redirect()`.

### 2.3 Lint: 4,994 errors, 4,035 warnings
- 4,274 `no-explicit-any`: weak typing, so wrong shapes like the one in 2.1 slip through.
- 206 `exhaustive-deps`: stale-data bugs in effects.
- 274 `no-require-imports`, 163 `no-unescaped-entities`, 88 `prefer-const`.
- About 1,500 of the warnings come from vendored minified files in `public/` (`pdf.worker.min.mjs`,
  mediapipe wasm glue). ESLint should ignore `public/`.

### 2.4 No safety net in CI
`.github/workflows/` holds a single workflow, which runs 2 requisition tests on a narrow set of paths.
Nothing runs `tsc`, `eslint` or `next build` on pull requests. The history shows the result: commit
`0dcef574` had to remove *merge conflict markers that were committed* to `AccountsWorkspace`. Every
failure above reached `main` because nothing checks it.

## 3. Structural issues

1. **Unclear frontend/backend boundary.** Client components (`'use client'`) import from `@/backend/...`
   (e.g. `UserManagementTable.tsx` imports `backend/services/userService` and `authService`;
   `PerformanceMarketingDashboard.tsx` imports `campaignAiEngine`). 75 client components also query
   Supabase directly with `.from(...)`, alongside 972 `fetch('/api…')` calls. Data access has no single rule.
2. **Three ways to create an admin Supabase client.** `backend/lib/supabase/admin.ts` (590 importers),
   `frontend/utils/supabase/admin.ts` (99 importers), and 84 files that read `SUPABASE_SERVICE_ROLE_KEY`
   directly. 16 of those create the client at **module level** with `process.env.X!`. If the env var is
   missing, `createClient` throws when the module is imported, not when the request runs. That wasn't
   tested here, because the build used dummy values.
3. **Unused path aliases.** `tsconfig` defines `@components/*`, `@services/*`, `@lib/*` and `@types/*`, but
   the code uses `@/frontend/...` and `@/backend/...` almost everywhere. `@types/*` also shadows the npm
   `@types` namespace. Pick one style.
4. **Scattered top-level folders.** `lib/`, `services/`, `agents/`, `ai-orchestrator/` (its own
   package.json), `task-manager/` (a whole module outside `backend/`, with `.md` plans mixed into the code),
   `whatsapp-test/`, `firmware/` and `data/` all sit next to `frontend/` and `backend/`.
5. **Test and demo routes shipped to production.** `app/loader-test`, `app/simple-test`, `app/test-loader`,
   `app/design-lab`, `app/cc-preview` and `app/landing_animation`, plus `frontend/components/deprecated/`.
6. **About 43 components look unimported.** This is a rough grep check and needs confirmation before
   deleting anything.
7. **15 crons run every minute** in `vercel.json` (65 crons in total), which costs a lot of serverless time.

## 4. Verdict

The structure isn't broken. The Next.js app router plus `frontend/` and `backend/` is a reasonable layout,
and the shared Supabase helpers are used by most of the code. The failures come from three things:

1. **No CI gate**, so type errors, hook-order bugs and even conflict markers reach `main`.
2. **Huge components**: in 2,000–5,000-line files, rule violations like conditional hooks go unnoticed.
3. **Weak typing** (4,300 `any`) hides contract changes like the `assessmentNote` one, so they only
   show up when someone runs `tsc` or a test.

## 5. Recommended order (small, safe steps)

1. ~~Fix the 2 test type errors and the 3 hook-order bugs.~~ **Done on this branch.** Each modal is now a
   small wrapper that returns `null` when closed and renders an inner component holding the hooks. The ticket
   page redirects in a `useEffect`. The test passes `{}` / `{ error }`, matching `assessmentNote`'s signature.
   Checked: `tsc` clean, the pratiksha test passes 5/5, no `rules-of-hooks` errors left in the 3 files,
   `next build` passes.
2. Add a CI workflow on PRs: `tsc --noEmit`, `eslint` (with `public/**` ignored), `next build`.
3. Split the 5 largest files whenever they're next touched. Start with `tickets/[ticketId]/page.tsx`:
   extract the comments, timeline, SLA and materials panels plus a `useTicket(ticketId)` hook.
4. Add one rule: client components never import `backend/services/*` and never use the admin client.
   Server data goes through `/api` or server components.
5. Remove the test routes and `deprecated/` after confirming nothing links to them.
