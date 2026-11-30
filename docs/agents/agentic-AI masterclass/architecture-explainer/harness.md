# 9. Agent harness

[Archive index](README.md)

Everything you build around the model.

The engineering layer surrounding the model: planning, memory, tools, state, permissions and execution controls. The vendor ships the model; you own the loop.

**Analogy**

the operating system behind an AI agent.

**Where it appears**

the large blue box. It holds the perception layer, memory, planning, instructions, the supervisor, the agents and the action layer.

![Harness anatomy diagram: user, external tools and model surround a harness box with twelve components (loop controller, planner, context manager, instructions, tool layer, memory, durable state, delegation, permissions, verification, model routing, telemetry), each tagged with the failure it stops. Below, the harness engineering method and four portable assets.](harness.png)

Each of the twelve components exists because of a specific production failure. The four portable assets are what an organisation keeps when it changes model or platform.

## How it works

- Agent = model + harness. A raw model becomes an agent only when a harness gives it state, tools, feedback and limits.
- The harness runs the loop, assembles context, executes tools, stores memory and state, enforces permissions and emits telemetry.
- Instructions live in versioned files (AGENTS.md, skills, memory notes) that are reviewed like code.
- Each part exists to cover something the model cannot do alone.

## Design points

- Practitioners argue that above a capability floor, the harness decides whether an agent works in production. This is a well-supported heuristic, not a controlled finding.
- Method: observe a failure, classify the gap, change the harness, add a regression test.
- Make state durable and tools safe to retry, so long runs survive crashes and pauses.
- Keep four assets portable: tools as MCP servers, instructions as files, evals as datasets, telemetry as open-standard traces.

## How it fails

- Blaming the model and waiting for the next one.
- Scaffolding that newer models no longer need and that now holds them back.
- Business logic tangled into one framework.
- Permissions that grow until the agent can do anything.

## What to measure

- Task success and pass^k on the eval suite.
- Share of failures caused by the harness against those caused by the model.
- Time from an observed failure to a fix with a regression test.

## What to do now

- Write the harness down as a product, with owners and a backlog.
- Log the exact input every model call received.
- Enforce permissions in the executor.
- Re-test and simplify the harness on every model upgrade.

## Interactive diagram details

### Loop controller

Runs the plan, act, observe, reflect cycle and enforces budgets and stop conditions. Without it, a run can continue indefinitely.

**How it works in practice**

- Calls the model, runs any tool calls it returns, appends the results and repeats.
- Enforces the stop conditions: goal check passed, step limit, token limit, time limit or no progress.
- Handles interruptions, retries and resumption from a checkpoint.

**Watch out for**

- A loop with no hard limits will eventually run away.
- Retries of a step that already had an external effect can duplicate it.

**Example**

A run stops at step 60 with a clear 'budget exhausted' result, which the application shows to the user with what was completed.

### Planner

Keeps an explicit plan or to-do artefact so long tasks stay coherent.

**How it works in practice**

- Provides a to-do tool or plan file and requires the agent to keep it current.
- Can separate a planning phase, sometimes with a stronger model, from execution.
- Shows the plan to the user for approval before any action on sensitive tasks.

**Watch out for**

- A plan the agent never updates becomes fiction.
- Over-planning simple tasks wastes steps.

**Example**

In plan mode the agent proposes six steps and waits; the user removes one before execution starts.

### Context manager

Assembles each prompt, compacts old turns, retrieves what is needed and keeps the cached prefix stable.

**How it works in practice**

- Decides what enters the context window on each call, and in what order.
- Truncates and summarises tool results, clears old ones and compacts the transcript near the limit.
- Loads documents, tool definitions and memories only when they are needed.
- Keeps the stable part of the prompt first so the provider's cache keeps hitting.

**Watch out for**

- Too much context degrades the model's attention; too little starves it.
- Compaction loses detail and breaks the prompt cache from the edited point.

**Example**

At 80% of the window the harness compacts the first 30 steps into a summary and carries on.

### Instructions

Files such as AGENTS.md, skills and sub-agent prompts carry project conventions. They are versioned and reviewed like code. Treat instruction files from untrusted repositories as untrusted.

**How it works in practice**

- A system prompt plus versioned files, such as AGENTS.md, that hold project conventions.
- Skills package a procedure with its scripts and are loaded only when relevant.
- All of it is stored in version control and reviewed like code.

**Watch out for**

- Instruction files from an untrusted repository can carry injected instructions.
- Long instruction files are paid for on every call and dilute what matters.

**Example**

A convention file tells the agent which test command to run and never to edit the generated folder.

### Tool layer

Registers tools, validates arguments, runs them and shapes the results. MCP clients live here.

**How it works in practice**

- Registers the tools, with their names, descriptions and schemas, and presents them to the model.
- Combines built-in tools (files, code execution, search) with external ones reached through MCP.
- Executes calls, shapes the results and rewrites errors so the model can act on them.

**Watch out for**

- Too many tools in view lowers selection accuracy; expose only what the task needs.
- Raw, oversized results flood the context.

**Example**

A failed query comes back as 'unknown column; valid columns are…' instead of a stack trace.

### Memory

Lessons, facts and preferences that persist across sessions, because the model remembers nothing between calls.

**Short-term memory**

- This is the context window: the system prompt, the conversation so far, tool results and the current plan.
- It lasts for one run or session and is gone when the session ends, unless the harness saves it.
- It is limited in size, and everything in it is re-read (and paid for) on every model call.
- The harness manages it: what goes in, in what order, and what is removed when it fills up.

**Long-term memory**

- Lives outside the model, in files, a database or a vector store, and persists across sessions.
- Three kinds are commonly distinguished: semantic (facts and preferences), episodic (what happened in past runs) and procedural (how to do things, such as instruction files and skills).
- Written at the end of a run or at checkpoints: lessons learned, user preferences, summaries of work done.
- Read at the start of a run or on demand through a search tool, and only the relevant pieces are loaded into the context window.
- Needs upkeep: remove duplicates, expire stale entries and keep each user's memory separate.

**Memory compaction**

- When the context window nears its limit, the harness asks the model to summarise the older turns and replaces them with that summary.
- A good summary keeps the goal, decisions made, open questions, the current plan and where files or results are stored; it drops raw tool output that has already been used.
- A lighter first step is tool-result clearing: old bulky results are replaced with a one-line stub while the conversation is kept.
- Anything that must survive compaction should first be written to long-term memory or a file, then referenced by name.
- Compaction is lossy and it invalidates the provider's prompt cache from the edited point, so it is triggered at a threshold, not on every step.

**How it works in practice**

- The harness loads relevant long-term memories into the context at the start of a run.
- It gives the agent tools to read, write and search memory during the run.
- It saves lessons and summaries at the end, and compacts short-term memory when the window fills.

**Watch out for**

- Memory poisoning: one bad or malicious entry affects every later run.
- Stale memories override current facts unless they are dated and pruned.
- Memory holding personal data needs the same access control and retention rules as any other store.

**Example**

After a run the agent notes that the region table uses 'veh_id', not 'vehicle_id'. The next run reads that note and avoids the same error.

### Durable state

Checkpoints every step and makes writes safe to retry, so long work survives crashes, pauses and hand-offs between sessions.

**How it works in practice**

- Saves the transcript, plan, artefacts and pending approvals after each step.
- Lets a run survive a crash, a deployment or a long wait for a person.
- Lets a run be replayed or branched for debugging.

**Watch out for**

- State kept only in memory is lost on restart.
- Resuming needs idempotent tools, or effects are duplicated.

**Example**

A run waiting two days for sign-off resumes exactly where it stopped.

### Delegation

Spawns subagents for sub-problems too large for one context, with limits on depth and budget.

**How it works in practice**

- Lets the agent start subagents, each with its own context, tools and budget.
- Passes a written brief down and a condensed result back.
- Limits the depth and number of subagents.

**Watch out for**

- Token use multiplies with each subagent.
- Vague briefs produce duplicated or missing work.

**Example**

A search-heavy sub-task runs in a subagent and returns a 300-word finding instead of 40,000 tokens of pages.

### Permissions

Allow-lists, approval gates and sandboxing. Enforced in the executor, not in the prompt.

**How it works in practice**

- Each tool call is classed as allow, ask or deny by rules written in code.
- Modes range from read-only, through ask-before-write, to autonomous inside a sandbox.
- Hooks let you run your own checks before and after each call.

**Watch out for**

- Rules in the prompt are not permissions.
- Blanket 'always allow' answers accumulate into no control at all.

**Example**

A hook blocks any shell command containing a force-push, whatever the model intended.

### Verification

Tests, validators and critics that decide whether the work is really done.

**How it works in practice**

- Runs tests, linters, schema checks or reconciliation queries on the agent's work.
- Feeds failures back into the loop as observations.
- Makes 'verification passed' a condition for finishing.

**Watch out for**

- An agent may weaken the check instead of fixing the work.
- Where no automatic check exists, a reviewer agent or a person is needed.

**Example**

The harness refuses to mark a task done while the test suite is failing.

### Model routing

Chooses a model per step through the gateway, with tiering and fallbacks.

**How it works in practice**

- Chooses a model per role or step: a strong one to plan, cheaper ones for routine work.
- Sets reasoning effort and output limits per task.
- Usually delegates the actual call to the AI gateway.

**Watch out for**

- Switching models mid-run loses the prompt cache.
- Prompts tuned for one model may not transfer.

**Example**

File search runs on a small model; the final code change is written by a large one.

### Telemetry

Emits a span for every step so behaviour can be traced, measured and audited.

**How it works in practice**

- Emits a span for every model call, tool call and decision, with tokens, cost and latency.
- Uses OpenTelemetry so the data can go to any backend.
- Makes each run reviewable step by step.

**Watch out for**

- Traces contain sensitive content; redact and control access.
- A harness that hides its internals cannot be debugged or audited.

**Example**

A reviewer opens a failed run and sees the exact tool result that misled the agent.

### User or application

Submits the task. The harness authenticates the caller, loads instructions and memory, and starts a run with budgets.

**How it works in practice**

- Starts a run with a goal and receives progress, approval requests and the result.
- Can interrupt, redirect or stop the agent.
- Interfaces include a terminal, an IDE, a chat window or an API call from another system.

**Watch out for**

- Unattended runs need stricter permissions, because nobody is watching.
- A user who cannot see what the agent is doing cannot correct it.

**Example**

A scheduled run with nobody present is limited to read-only tools and writes its findings to a report.

### External tools (MCP)

Reached through the tool layer over MCP. Building tools as MCP servers keeps them usable from any harness.

**How it works in practice**

- The harness acts as the MCP host and connects to approved servers.
- Their tools appear to the model beside the built-in ones.
- The same permission rules apply to both.

**Watch out for**

- Each server adds tool definitions to the context and to the attack surface.
- Third-party servers need vetting and version pinning.

**Example**

Adding the fleet database server gives the agent five new read tools without any change to the harness code.

### Model (vendor)

The part you do not own. Vendors improve it every few months, which is why the harness should be re-tested and simplified at each upgrade.

**How it works in practice**

- The model supplies reasoning and language; it holds no state between calls.
- It is the one component you rent instead of own.
- A new model version can be swapped in behind the same harness.

**Watch out for**

- Behaviour shifts between versions; re-run the evals before switching.
- Building on one vendor's special features makes switching harder.

**Example**

The team moves to a newer model in a day because tools, instructions and evals stayed the same.

### Harness engineering method

Observe a failure, classify the gap, change the harness so the failure is caught or impossible, and add a regression test. Do not wait for a better model by default.

**How it works in practice**

- Read traces to find a recurring failure.
- Change the harness: a tool, an instruction, a check or the context handling.
- Add an eval for the failure and re-run the suite.
- Repeat. Most reliability gains come from this loop, not from changing the model.

**Watch out for**

- Changing several things at once hides which one helped.
- Scaffolding built to compensate for an old model's weakness may hold a newer model back; re-test and remove it.

**Example**

The agent keeps forgetting to run tests. A hook that runs them after every edit fixes it without touching the prompt.

### Portable asset: tools

Tools built as MCP servers survive a change of model or harness.

**How it works in practice**

- Tools defined behind MCP servers work with any harness that speaks the protocol.
- Task-shaped, well-described tools keep their value across model generations.
- They are versioned and tested like any other API.

**Watch out for**

- Tools written against one framework's private interface must be rewritten when you move.
- Descriptions tuned to one model may need adjusting for another.

**Example**

The same fleet server is used by a coding assistant, a chat assistant and a scheduled reporting agent.

### Portable asset: instructions

Instructions kept as versioned files move with you.

**How it works in practice**

- Convention files and skills are plain text and scripts in version control.
- They record how your organisation does things, which no vendor can supply.
- Open formats, such as AGENTS.md, are read by several harnesses.

**Watch out for**

- Instructions that depend on one product's features do not travel.
- Unreviewed instruction changes are untested behaviour changes.

**Example**

A procurement-checklist skill written for one assistant is reused unchanged by another.

### Portable asset: evals

Eval sets are durable datasets that outlive tools and models.

**How it works in practice**

- A task set with graders defines what 'good' means for your work.
- It lets you compare models and harnesses on your own tasks instead of public benchmarks.
- It is the asset that makes every other change safe.

**Watch out for**

- Graders tied to one harness's trace format need an adapter.
- An eval set that is never refreshed stops reflecting real use.

**Example**

When a new model is released, the team knows within a day whether it is better for their tasks.

### Portable asset: telemetry

Traces in an open standard can be sent to any compatible backend.

**How it works in practice**

- Traces in OpenTelemetry format can move between observability backends.
- Historical traces are the raw material for new evals and for diagnosing regressions.
- Cost and usage history supports budgeting and vendor negotiation.

**Watch out for**

- Proprietary trace formats lock the history to one tool.
- The GenAI conventions are still changing, so expect some migration work.

**Example**

A year of traces is replayed against a candidate model to estimate its cost before switching.

