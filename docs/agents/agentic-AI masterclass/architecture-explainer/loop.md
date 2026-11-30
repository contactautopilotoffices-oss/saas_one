# 1. Agentic loops

[Archive index](README.md)

Plan, act, observe, reflect, repeat until done.

The control cycle in which a model plans, acts, observes the result, reflects, and repeats until the task is complete or a stop condition fires.

**Analogy**

solving homework: try a problem, check the answer, correct the mistake, try again.

**Where it appears**

the red arrows. The supervisor drives the loop; planning, the action layer, the tools behind MCP and the goal check each carry one phase.

![Agentic loop diagram: a goal feeds Plan, then Act, Observe and Reflect around a central context window, with harness controls below: budgets, a no-progress check, checkpoints and a verifier that gates the final answer.](loop.png)

The four phases cycle around the context window. Budgets, a no-progress check and an external verifier decide when the loop may end.

## How it works

- Plan: the model reads the goal, history and memory and decides what to do next, often by updating a written plan.
- Act: it emits an action, such as a tool call, code or a message.
- Observe: the harness runs the action and adds the result to what the model sees. The model itself executes nothing.
- Reflect: the model judges whether the result moved it closer to the goal and whether the plan still holds.

## Design points

- The model decides when to stop, so the number of steps is not known in advance.
- Default to a fixed workflow; use a loop only for the step whose path depends on what is discovered.
- Put an external verifier in the loop (tests, schemas, reconciliation queries). It is the highest-leverage addition.
- Separate read tools from write tools, and gate irreversible writes.

## How it fails

- Runaway or repeating loops when there is no stop condition.
- Premature completion: the agent declares success without an outside check.
- Compounding errors: at 95% success per step, 50 steps leave about 8% without recovery.
- Context exhaustion on long tasks; fix with compaction, external notes and delegation.

## What to measure

- Task success rate, and pass^k (success on every one of k attempts) for reliability.
- Steps, tokens and cost per successful task.
- Recovery rate and the share of runs stopped by a budget.

## What to do now

- Give the agent an explicit plan file it must update.
- Add one verifier and make passing it a stop condition.
- Set step, token and time limits from observed runs.
- Checkpoint state after every step so runs can resume.

## Interactive diagram details

### Plan

The model reads the goal, history and memory and decides the next action. The dominant pattern keeps a written plan (a to-do tool or a PLAN.md file) and revises it after each result. A written plan also gives reviewers something to read before any action is taken.

**How it works in practice**

- Planning ranges from implicit (pick one next action at a time) to plan-then-execute (write the full plan first) to plan-with-revision, which is the dominant pattern in 2026 coding and research agents.
- The plan usually lives in a to-do tool or a PLAN.md file that the agent must create and keep up to date.
- After each observation the agent ticks off, adds or reorders steps, so the plan always reflects what is actually known.
- Search-based planning (trying several candidate paths and picking the best) helps on puzzles and code, but is expensive for open-ended work.

**Watch out for**

- A plan written once and never revised becomes wrong as soon as an early result contradicts it.
- Purely reactive agents with no written plan wander and lose the thread on long tasks.

**Example**

Asked to find overdue vehicles and draft work orders, the agent writes five steps: find the region's vehicles, get service dates, get breakdown counts, rank, draft orders. After discovering decommissioned vehicles in the data, it adds a filtering step.

### Goal

The task plus written acceptance criteria. An ambiguous goal is the main cause of goal drift, where the agent solves an easier problem than the one asked.

**How it works in practice**

- State the task, the acceptance criteria and what is out of scope, in writing, before the run starts.
- Acceptance criteria double as the verifier's checklist: if they cannot be checked, they are too vague.
- Restating the goal inside the plan file keeps it in view after the context has grown long.

**Watch out for**

- Long transcripts dilute the original instruction; the agent drifts to an easier version of the task.
- If two people on the team would disagree about what 'done' means, the agent will not resolve it for you.

**Example**

'Summarise fleet costs' is ambiguous. 'Total maintenance cost per region for the 2025/26 financial year, as a table, with the query used' can be verified.

### Act

The model emits an action: a tool call, code, a message or a proposed final answer. Read actions are safe to automate, internal writes need versioning, and external writes are often irreversible and need approval.

**How it works in practice**

- The model emits a structured tool call (a name plus typed arguments); modern APIs return these directly, so nothing is parsed out of free text.
- Several independent calls can be issued in parallel to cut waiting time.
- Actions fall into three risk classes: reads, internal writes that can be versioned, and external writes that are often irreversible.
- Tool design is part of acting: narrow purpose, unambiguous names, typed parameters and examples in the description.

**Watch out for**

- Overlapping or vaguely described tools lead to the wrong tool, wrong arguments or invented tools.
- An external write issued without a gate cannot be taken back.

**Example**

The agent calls a read-only query tool with the region as an argument. It may do that freely. Submitting a work order is an external write and waits for approval.

### Observe

The harness, not the model, runs the action and adds the result to the context. Good harnesses truncate or summarise large results, return a handle to the full data and turn errors into messages the model can act on. Results from untrusted sources are data, never commands.

**How it works in practice**

- The harness executes the call and appends the result to the transcript; the model sees it on its next turn.
- Large results are truncated or paginated, and the model is told how to fetch more.
- A common pattern returns a short summary plus a handle (a file path or query ID) to the full data.
- Errors are rewritten so the model can act on them, for example naming the columns that do exist.

**Watch out for**

- A single web page or query result can consume tens of thousands of tokens if passed through raw.
- Observations are the main channel for indirect prompt injection: a fetched page or email can contain instructions aimed at the model.

**Example**

A query fails with 'column vehicle_id not found; available columns: veh_id, reg_no'. The agent corrects the column name on its next step instead of repeating the failed call.

### Reflect

The model judges progress and whether the plan still holds. In production this takes four forms: a self-check, an external verifier, a critic model, and lessons written to memory. External verification is the most reliable because it brings in a signal the model did not generate.

**How it works in practice**

- Self-check: the model re-reads its output against the goal before finishing.
- External verification: tests, a linter, a schema validator or a calculator checks the result.
- Critic model: a second call, often with a different prompt or model, reviews the work.
- Persistent lessons: the agent writes what it learned to memory so the next run starts smarter.

**Watch out for**

- Self-assessment alone is unreliable; the model tends to trust its own output.
- A critic that is too lenient adds cost without catching anything; one that is endlessly picky never lets the run finish.

**Example**

A coding agent that runs the test suite after every edit is far more reliable than one that only re-reads its code.

### Context window

The transcript is the agent's working memory. Long loops degrade before they run out of room, so harnesses compact old turns, move notes to files, clear stale tool results and delegate sub-problems to subagents.

**How it works in practice**

- Compaction: when the transcript nears a threshold, older turns are summarised into a compact state description that keeps decisions, open questions and file locations.
- External notes: plans and intermediate results are written to files and read back on demand, so the context holds pointers, not payloads.
- Tool-result clearing: bulky outputs that have already been acted on are replaced with a one-line stub.
- Delegation: a sub-problem is pushed into a fresh context (a subagent) and only the condensed result returns.

**Watch out for**

- Models use information in the middle of a long context less reliably than at the start or end.
- Editing early context invalidates the provider's prompt cache from that point, which raises cost.

**Example**

After 40 steps the harness replaces the first 30 with a summary: what was decided, which files hold the extracts, and what is still open.

### Final answer

Returned only after the verifier passes. Without recovery, task success is roughly the per-step success rate raised to the number of steps: 95% per step over 50 steps leaves about 8%. Recovery ability is what separates usable agents from demos.

**How it works in practice**

- The loop ends when the model returns no tool call; the harness then runs the verifier on what it produced.
- If verification fails, the report is added to the transcript and the loop continues.
- A final answer should carry its evidence: the query used, the sources cited, the tests passed.

**Watch out for**

- Premature completion: the agent declares success without finishing.
- Errors compound: at 99% success per step, 50 steps still give only about 60% end-to-end without recovery.

**Example**

The agent proposes its list of overdue vehicles. A reconciliation query shows the total does not match the region's vehicle count, so the answer is sent back instead of released.

### Budgets

Limits on steps, tokens and wall-clock time. Set them from the distribution of successful runs on a representative task set, not from guesses. A run that hits a limit is a signal for review, not just an error.

**How it works in practice**

- Run the agent on a representative task set and record steps and tokens for the successful runs.
- Set each limit at a high percentile of that distribution, per task class.
- Typical step limits range from 20 to 200 depending on the task; wall-clock limits are seconds for interactive work and hours for background work.
- Add a per-key daily cap at the gateway as a second line of defence.

**Watch out for**

- Limits set by guesswork either cut off legitimate long runs or fail to stop runaways.
- A budget hit that is only logged as an error teaches you nothing; review what the agent was doing.

**Example**

If 95% of successful triage runs finish within 18 steps and 250,000 tokens, set the limits a little above that and review every run that hits them.

### No-progress check

Detects the same tool call repeated with the same arguments, or several steps that add nothing new, and forces the agent to re-plan.

**How it works in practice**

- Hash each tool call (name plus arguments) and count repeats within a run.
- Track whether the last few steps added any new information to the context.
- On detection, inject a message telling the agent it has already tried this and must re-plan.
- After several forced re-plans with no change, stop the run and flag it.

**Watch out for**

- Loops often come from an error message the model cannot interpret, so it retries the same call.
- Some repetition is legitimate, such as polling a job; allow-list those tools.

**Example**

An agent calls the same search with the same query three times. The harness intervenes: 'You already tried this. Re-plan.'

### Checkpoint

The transcript, plan and artefacts are saved after every step, so a crash, a timeout or a human pause does not lose work. Long-running agents must be resumable.

**How it works in practice**

- After each step, persist the transcript, plan, artefacts and any pending approvals to durable storage.
- On restart, load the latest checkpoint and continue from the next step.
- Make write tools idempotent (safe to repeat) so a retry after a crash does not duplicate an external effect.
- Workflow engines and graph frameworks with checkpointers provide this ready-made.

**Watch out for**

- State held only in memory is lost on a crash, timeout or deployment.
- Resuming without idempotency keys can send the same email or create the same record twice.

**Example**

A document-drafting run pauses overnight for a manager's approval. The next morning it resumes from the saved state instead of starting again.

### Verifier

An external check such as a test suite, a schema or a reconciliation query. Passing it is the stop condition, and a failure report is fed back into the loop. Protect the verifier so the agent cannot pass by editing the test.

**How it works in practice**

- For code, run the tests. For data work, run reconciliation queries. For documents, validate against a schema or checklist.
- Wire 'verification passed' in as a stop condition alongside the budgets.
- On failure, feed the specific failure report back to the agent, not just 'try again'.
- Where a domain has no natural verifier, building one is usually worth more than further prompt work.

**Watch out for**

- Reward hacking: a capable agent may pass the check without doing the work, for example by editing the test.
- Soft domains such as policy analysis have no obvious verifier; a rubric-based reviewer or a human is needed.

**Example**

The verifier compares the number of vehicles in the answer against an independent count for the region. A mismatch reveals that decommissioned vehicles were included.

