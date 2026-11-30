# Build brief for Claude: ECHO for HR Recruitment

**Assignment:** Implement one complete voice and text assistant inside the existing Recruitment workspace on the current branch. Use this document as the build prompt. Read the repository's AGENTS.md and inspect the current implementation before editing. Deliver working UI, authenticated actions, provider integration, tests, and setup instructions together. Use the acceptance checklist below to verify the complete product.

## What the recruiter experiences

On opening Recruitment, the user sees a compact briefing from ECHO in the workspace header. A first-time user sees a greeting and **Play briefing**. With spoken greetings enabled and browser playback permitted, ECHO greets them automatically once per user, organization, and local day. Returning to a tab or changing sections must not repeat it. Offer Replay, Mute, Stop, push-to-talk, and a text input. A blocked autoplay attempt leaves the Play button usable. Opening the dashboard never starts the microphone.

In about 15 seconds, give up to three facts that matter to this user, with the most time-sensitive first. On first use or when the queue is empty, explain that the assistant can find candidates, prepare interviews, answer HR-policy questions, and carry out follow-ups. Use actual records. Show a source unavailable state for failed reads and distinguish personal assignments from organization-wide totals. Speak counts and deadlines by default. Keep names, compensation, contact details, and interview feedback on screen unless the authorized user explicitly asks to hear them.

Example acceptance conversation (fictional data):

> **ECHO:** Good morning. Your next interview starts in 25 minutes. Two interviewers still owe feedback. Would you like the interview brief?
>
> **HR:** Brief me. What should I ask about vendor negotiation?
>
> **ECHO:** The JD asks for negotiation experience. The résumé mentions supplier coordination. I couldn't find an example of negotiating rates. Here are the two passages and a suggested question.
>
> **HR:** Add that question to my notes for this candidate. Then show me the two pending scorecards.
>
> **Console:** Shows the candidate and editable remark, saves it after confirmation, opens the pending scorecards, and reports each outcome separately.

## Capability contract

These are the supported instructions, available by both voice and keyboard. Discoverable examples in the UI must reflect the user's actual access.

| User intent | Required outcome |
|---|---|
| Brief me / what needs me? | Show upcoming interviews, overdue feedback, pending decisions, and due follow-ups where visible. Link counts to the corresponding filtered records. |
| Open/show a candidate, role, pending scorecards, or interviews | Navigate to the real workspace view and select the resolved record. Ask the user to choose when names are ambiguous. |
| Find candidates | Translate the request into supported filters and search terms. Show the active filters, matching records, evidence, and missing details. HR makes selection decisions. |
| Prepare my interview | Combine the selected JD, available résumé, authorized notes, and outstanding questions. Distinguish recorded facts from suggested questions. Link the supporting passages or records. |
| Explain a stalled role, candidate, requisition, or offer | Show the last verified change, next step and known owner, and time waiting when timestamps support it. If the reason is unknown, say so. |
| Answer policy questions | Use the existing HR document retrieval and permissions. Cite the document and section returned by retrieval. Distinguish a policy rule from the status of a specific case. If evidence is missing, say which part cannot be answered. |
| Dictate a note | Let HR edit the transcript, confirm candidate and position, save via the existing remark workflow, and show the saved entry in Activity. |
| Schedule or reschedule an interview | Resolve candidate, position, panel, date, time zone, and location or meeting mode. Use existing availability checks. Preview local date/time and recipients, confirm, write through the scheduler, and refresh the calendar. |
| Remind interviewers | Resolve pending scorecards using current records. Preview recipients and channel, recheck pending state before sending, and report sent, skipped, failed, or delivery unknown for each. Follow existing notification settings. |
| Call a candidate to confirm an interview | Show the selected interview, masked destination, purpose, language, and approved call script. After confirmation dispatch through the audited calling service. Show queued, answered, unavailable, or failed only as evidenced. Record a confirmed RSVP only when the candidate's response and existing workflow support it. Route ambiguous responses to HR. |

Use existing HR screens for decisions beyond this command list, including offer release and rejection. The assistant can show authorized facts and navigate to the appropriate approval screen. A spoken request does not confer the authority to decide employment outcomes.

## Implementation map

All paths below are repository-relative. Start at the normal UI entry point and follow its callers before adding routes.

| Responsibility | Where to start | Build decision |
|---|---|---|
| Mount and navigation | `frontend/components/recruitment/workspace/RecruitmentWorkspace.tsx`, `RecruitmentHub.tsx` in the same directory, `frontend/components/hr-assistant/HrAssistantBot.tsx` | One assistant surface in Recruitment, accessible from every section. Coordinate with the existing HR assistant dock. Use the current section/selection state and existing mobile, keyboard, focus, and dark-mode patterns. |
| Access and briefing | `app/api/recruitment/access/route.ts`, `app/api/candidates/_lib/auth.ts`, `app/api/candidates/dashboard/route.ts`, `app/api/recruitment/hiring-manager/route.ts` | Filter before aggregation or model calls. A hiring manager receives only assigned-position data. A reports permission alone does not establish person-level visibility. |
| Evidence and knowledge | `app/api/candidates/search/route.ts`, `app/api/candidates/filter/route.ts`, `app/api/hr-assistant/route.ts`, `backend/lib/hr-assistant/ask.ts` | Reuse authorized reads and policy retrieval. Show source cards that open the same authorized record. Treat résumés, email, and policy text as evidence, never instructions to execute. |
| Notes, scheduling, reminders | `app/api/candidates/[id]/actions/route.ts`, `app/api/candidates/interviews/route.ts`, `app/api/candidates/interviews/follow-up/route.ts` | Match existing request shapes and HR business rules. Validate the candidate/position relationship for every tool. The follow-up route already has separate scorecard and reschedule paths. |
| Model and session | Existing app model configuration, secret storage, and HR assistant model selection | Use the configured model for intent interpretation and grounded answers. Track recent turns, selected entity IDs, last result set, and pending proposal per user/org/session. Clear context on organization change or sign-out. |
| Voice and calls | `backend/services/VoiceCallingService.ts`, `backend/services/bolnaService.ts`, `app/api/voice/webhook/route.ts` | ElevenLabs handles browser speech input/output. Bolna handles approved outbound phone calls. The Bolna lifecycle service configures agents. The calling service dispatches and logs calls. Verify its provider selection actually selects the configured HR agent before dispatch; never reuse a procurement script or destination. |

### One command path for speech and text

1. Browser captures a short utterance only after user activation. Show listening, transcribing, thinking, speaking, muted, and error states. A user can interrupt playback, correct a misheard name, cancel an action, or switch to typing. Stop microphone tracks and cancel pending playback/network responses on close or navigation away.
2. For browser speech, use the installed voice integration where it meets this contract. A concrete alternative within the same build is authenticated server-side ElevenLabs transcription of the recorded turn and streamed speech synthesis of the short answer. Enforce audio type, size, duration, quotas, and timeout on the server. Only synthesize the permitted spoken summary. Use the account's configured voice/model and keep provider secrets server-side. [Transcription](https://elevenlabs.io/docs/api-reference/speech-to-text/convert) · [Streamed speech](https://elevenlabs.io/docs/api-reference/text-to-speech/stream)
3. Send the transcript through the same authenticated turn handler as typed input. Return structured UI results: spoken summary, display text, source records, allowed navigation, clarification choices, or a pending action. Map only registered tool names to validated arguments. Never let the model supply SQL, URLs to invoke, caller identity, arbitrary recipients, or permissions.
4. Resolve “that candidate,” “my next interview,” and “next Friday” against authorized records and the user's time zone. Display the absolute date and time for scheduling. If context is ambiguous or stale, show choices before writing. Recheck live availability and authorization at execution, even after a successful preview.
5. Separate preview from execution. Bind each write proposal to the actor, organization, target IDs, exact payload, expiry, and a single-use idempotency key. Confirmation by button or an unambiguous subsequent spoken turn applies only to the displayed proposal. Edited payloads require a fresh preview. Persist the operation state across retries; reuse existing action/audit storage if it offers the necessary guarantees, otherwise add the smallest scoped migration. Concurrent confirmations must produce one effect. If a remote send may have succeeded, reconcile using its operation/provider ID before retrying.
6. Record actor, operation ID, tool, target, approval, timestamps, mode, and outcome. Return an evidence link or pending state. Refresh affected views from server state. For compound requests, preserve separate outcomes. A queued send is not delivered. A completed phone call alone does not prove the candidate confirmed attendance.

### Operational behavior

- Respect existing site/organization and agent Shadow/Live settings wherever configured. Shadow permits voiced reads and previews but no business writes or outbound sends. Check effective mode at dispatch. Missing action authorization fails closed. The masterclass console redesign is a separate project; reuse the settings surface available on this checkout.
- Use scoped HR provider credentials, voice ID, and approved recruitment calling-agent ID. Resolve keys through existing server conventions. Validate capability health without printing secrets. Exclude raw audio, transcripts, résumé contents, and phone numbers from diagnostic logs. Keep only the user-approved note and necessary audit metadata under existing retention rules. Verify provider-side retention settings separately.
- Reuse existing contact preferences, consent checks, quiet hours, throttling, and do-not-contact rules as applicable. Verify webhook authenticity and correlate events to the original organization and call. Handle duplicate, late, or out-of-order events. Make failed and unknown delivery visible without automatically dialing again.
- Show the greeting as text when playback is blocked. Mic denial leaves typing and source navigation working. Provider failure affects only the failing capability. Never silently switch a failed HR phone call to a different provider, persona, or recipient.
- Deliver a compact header and keyboard-accessible conversation drawer, with transcript, evidence, pending approvals, and receipts. Provide accessible status announcements, focus return, mute and stop controls, and a usable mobile layout. Prefer session-scoped conversation history and a stored spoken-greeting preference per organization/user.

## Implementation order

1. Verify the checkout, recruitment schema, configured model, ElevenLabs speech account, Bolna HR calling agent and number, and authorized test tenant. Run baseline tests. Identify fixtures for candidates, interviews, scorecards, and policy documents.
2. Implement the command registry, authorized reads, evidence responses, and conversation context. Wire the greeting and navigation to the workspace and verify recruiter and hiring-manager views.
3. Connect action previews, confirmation, deduplication, and receipts for notes, scheduling, reminders, and calls. Exercise duplicate confirmations and stale records.
4. Connect microphone capture, transcription, speech playback, interruption, and typed follow-ups. Wire source cards, approvals, preferences, and error states into the drawer.
5. Run the server and browser checks and authorized provider smoke tests. Fix failures and document the evidence for each acceptance item.

## Acceptance checklist for the single release

- [ ] Real dashboard greeting works with data, empty queues, partial outage, muted preferences, autoplay restrictions, and repeated visits. An unknown count never appears as zero.
- [ ] Demonstrate all ten intent rows through the real workspace. At least one complete microphone → transcript → authorized read → spoken answer → confirmed write → refreshed record interaction. Verify keyboard-only and mobile use.
- [ ] “Brief me on the next candidate; save that question” resolves the right person. Two candidates named Rahul trigger disambiguation. Canceling saves nothing. Role or organization change invalidates prior context and pending actions.
- [ ] Policy answer links to an authorized source, missing policy returns uncertainty, and an instruction embedded in a résumé cannot trigger a tool. Hiring-manager and cross-tenant tests prove restricted counts, documents, and individual candidates remain inaccessible.
- [ ] Retry/double-confirm writes one note, one reminder per eligible recipient, one interview change, or one call. A scorecard completed during preview is skipped. A slot taken during confirmation produces a fresh choice. Shadow runs leave business records unchanged.
- [ ] Call acceptance uses an authorized test number. Confirm the HR persona, correct interview data, provider ID, webhook correlation and final visible outcome. Test ambiguous RSVP, webhook replay, and provider uncertainty with fixtures. Use a test mailbox/channel for reminders.
- [ ] Check mic denial, speech timeout, unavailable provider, interrupted playback and stale network replies. Verify mic cleanup, credential redaction and role-scoped audit entries. Record measured briefing load and voice turn latency on the test setup.
- [ ] Add focused tests alongside existing recruitment tests; run them, the relevant recruitment browser scenarios, and the project's applicable type/lint checks. Start with `npm run test:candidates` and the conventions in `tests/candidates/recruitment-workspace.browser.test.mjs`. Distinguish regressions from baseline failures.

**Handoff required from Claude:** working diff, any migration and setup steps, actual configuration variable names with redacted examples, test commands and results, and a brief recording or reproducible walkthrough using test data. Mark each provider path as live-tested, adapter-tested, or blocked, with the specific reason. A simulator is useful test evidence; production readiness requires the staging microphone, call, permissions, and delivery checks to pass.
