# ECHO — the Recruitment assistant

Code: `backend/lib/candidates/assistant.ts` (the turn), `app/api/candidates/assistant/` (turn, `speech`, `speak`),
`frontend/components/recruitment/workspace/EchoAssistant.tsx` (the strip and drawer). Tests:
`tests/candidates/assistant.test.ts`.

This release reads only. Notes, scheduling, reminders and candidate calls answer "I can't do that from here yet" until
the confirm-before-write step is built.

## Agent Spec — ECHO

**1. Workflow or agent?**  workflow
   Justification `[BAA p.104]`: the pathway is known ahead of time. One model call names one of eight fixed tools; the
   tool then runs as ordinary code. Nothing loops, and the model never sees a tool result.
   Head-to-head vs. the deterministic path `[BAA pp.94–95, 99]`: no prior path exists.

**2. Context** `[BAA p.112]`
   What this agent knows that its neighbours don't: the routing call knows the eight tools, the recruiter's message,
   the last six turns and the *names* of the selected candidate and role. It is given no ids and no record text. The
   interview-questions call knows one candidate's job description, résumé (contacts masked) and remarks, and has no tools.

**3. Cost of a false positive** `[BAA p.112]`
   Routing: low → model tier chosen: fast (Haiku, then Sonnet), job `candidate_assistant_route`, because a wrong pick
   only shows a read the recruiter did not ask for and changes nothing.
   Interview questions: medium → mid tier (Sonnet, then Haiku), job `candidate_assistant_answer`, because the questions
   may be put to a real person; HR reads them first and every quote is checked against the record in code.

**4. Tools**
   | tool | description reviewed for when-not-to-use? `[BAA p.107]` | returns errors as text? `[BAA p.94]` | args validated? `[BAA p.93]` | MCP? `[BAA p.106]` |
   |---|---|---|---|---|
   | brief | yes | yes | yes (none) | no |
   | open_view | yes | yes | yes (fixed list of screens) | no |
   | open_record | yes | yes | yes (name looked up in the org; several matches ask) | no |
   | find_candidates | yes | yes | yes (text, 500 chars; search rate limit) | no |
   | prepare_interview | yes | yes | yes | no |
   | explain_stall | yes | yes | yes | no |
   | policy | yes | yes | yes | no |
   | unsupported | yes | yes | yes | no |

**5. Prompt** `[BAA pp.105, 114]`
   Numbered ordered steps: yes (both prompts)   Explicit no-skip clause: yes
   Single-shot tone example: yes (routing)   Terminal state written to data: N/A, a read changes no data.

**6. Memory** `[BAA pp.100–103]`
   Does this workload repeat?  no
   No write-tool. The conversation's context lives in the browser session and every id in it is looked up again.

**7. Multi-agent?** `[BAA p.116]`
   Single workflow with two model calls, split by context `[BAA p.112]`. A change to the routing prompt cannot regress
   interview questions: they are a separate prompt, job and model tier.

**8. Evaluation — all four axes** `[BAA pp.118–119]`
   System: one log line per turn (tool, routing model, outcome, milliseconds). Provider error rate not tracked.
   Quality assurance (rubric: family __, tier __, scale __, manual audit __%) `[BAA pp.96–98]`: ABSENT. No rubric yet.
   Tool interaction (expected tool set + order; measured call count) `[BAA p.95]`: tool execution is covered by
   `tests/candidates/assistant.test.ts` with a stand-in router. Routing accuracy on real phrasing is NOT measured: there
   is no labelled set of requests yet.
   Agent efficiency (tokens, steps, ₹/successful run; token-vs-tool trade noted) `[BAA p.119]`: one routing call per
   turn, one more for interview questions; "find candidates" reuses the Search screen's two calls. Tokens are not recorded.

**9. Trace** `[BAA pp.119–120]`
   Run/step telemetry wired: partly (log line only, not stored)   Ad-hoc single-agent testing done before scale: not
   yet against a live model `[BAA p.116]`

**10. Laws knowingly violated, and why:**
   - **L5, L6**: not evaluated on the quality axis, and routing accuracy is unmeasured. ECHO must not be called
     "evaluated" until a labelled request set and a rubric exist.
   - **L14**: the trace is a server log line, not a stored run. A stored trace comes with the operations table that the
     confirm-before-write step needs.
   - **L9**: tools are in-process functions, not MCP servers, because each is an existing recruitment function that must
     run with the signed-in recruiter's organisation and access, and ECHO is their only caller.

## Setup

| Setting | Needed | What it does |
|---|---|---|
| `supabase/migrations/20261130000001_ai_models_echo_assistant.sql` | To change ECHO's models on the HR AI models screen | Until a person runs it, ECHO works on its default models and the screen cannot save a choice. |
| `ELEVENLABS_API_KEY` | For voice | Without it ECHO still works by typing; the two voice routes answer 503. |
| `ELEVENLABS_VOICE_ID` | Optional | ECHO's voice. Defaults to the voice the calling agent already uses. |
| `ECHO_TTS_MODEL`, `ECHO_STT_MODEL` | Optional | Override the speech models (defaults: the account's default voice model, `scribe_v2`). |
| `VOICE_ANSWER_SECRET` | Optional | Signs the lines ECHO may speak. Falls back to a key derived from the service-role key. |
