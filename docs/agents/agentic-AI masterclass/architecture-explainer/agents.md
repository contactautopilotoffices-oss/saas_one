# 3. Subagents and multi-agent systems

[Archive index](README.md)

A supervisor delegates to specialised agents.

Specialised agents collaborate on a task: the work is delegated, each agent has its own isolated context, and the outputs are merged.

**Analogy**

a team with different skills, organised by a captain who gives each member a job.

**Where it appears**

the three agents under the supervisor. It hands them sub-tasks and merges what they return.

![Orchestrator-worker diagram: a user question goes to a lead agent, which dispatches research, coding, reviewer and data agents in parallel. They write to an artefact store; the lead agent synthesises, a citation pass verifies, and a merged result is returned. Side panels list when to use the pattern and common failures.](agents.png)

The lead agent fans out to workers that each spend their own context, keeps full findings in a shared store, and returns a result only after a citation pass.

## How it works

- A lead agent splits the task and writes each worker an objective, boundaries, output format, tools and budget.
- Workers run in parallel, each in a fresh context, and return a condensed result.
- Full findings go to a shared store so detail is not lost in summaries.
- The lead agent checks for gaps, merges, and runs a verification or citation pass.

## What the evidence says

- Anthropic reported its multi-agent research system beat a single agent by 90.2% on an internal evaluation.
- The cost was about 15 times the tokens of a chat; a single agent uses about 4 times.
- A Berkeley study of seven frameworks found 14 failure modes and often minimal gains over a single agent.
- The pattern pays off for broad, parallel work that exceeds one context window. Tightly coupled work, such as most coding, gains less.

## How it fails

- Vague delegation: workers duplicate each other or miss parts of the task.
- Agents ignore or contradict each other's findings.
- Weak verification: a confident but wrong final answer.
- Cost explosion when agents can spawn more agents.

## What to measure

- Quality against a single-agent baseline at the same token budget.
- Tokens and cost per task; number of agents spawned.
- Duplicate work, coverage and citation accuracy.

## What to do now

- Prove a single agent is not enough before adding more.
- Confirm the task splits into independent parts.
- Cap depth and the total number of agents.
- Trace every agent end to end.

## Interactive diagram details

### Lead agent (orchestrator)

Splits the task and writes each worker a delegation message: objective, boundaries, output format, tools, effort budget and done criteria. Vague delegation is the most common root cause of multi-agent failure.

**How it works in practice**

- It writes a plan, decides how many workers the task deserves and dispatches them in parallel.
- Each delegation message states the objective, what is out of scope, the output format, which tools to use, an effort budget and when to stop.
- It scales effort to the question: a simple fact needs one agent and a few calls; complex research may need ten or more.
- It often runs a stronger model than the workers.

**Watch out for**

- An instruction as loose as 'research the semiconductor shortage' makes workers duplicate each other or miss parts.
- Letting workers spawn their own workers multiplies cost unpredictably; cap depth at one.

**Example**

For a ten-jurisdiction policy comparison, the lead agent creates one worker per jurisdiction plus one for international frameworks, each with the same output schema.

### User question

The pattern suits broad questions with many sources and independent parts. If the raw material fits comfortably in one context window, subagents are probably unnecessary.

**How it works in practice**

- First ask whether a fixed workflow could do it; if the steps are known, build that.
- Then ask whether one well-equipped agent could do it; measure before adding more.
- Multi-agent earns its place when the question is breadth-first and the raw material exceeds one context window.

**Watch out for**

- Tightly coupled work, such as most coding, has few truly parallel parts and gains little.
- A one-paragraph factual question does not justify fifteen times the tokens.

**Example**

'Compare AI policy across ten jurisdictions' fits the pattern. 'Does jurisdiction X have an AI act?' does not.

### Research agent

Reads a large amount of material in its own context and returns a short summary. This compression is the main reason subagents help. The token figures in the diagram are illustrative.

**How it works in practice**

- Starts with a clean context and its own tools, usually web search and fetch.
- Explores broadly first, then narrows, and calls tools in parallel where it can.
- Returns a short, structured summary with sources, and writes the full findings to the shared store.

**Watch out for**

- It reads untrusted web content, so it should have no access to private data.
- Without a budget it can keep searching long after it has enough.

**Example**

One worker reads eight long pages about a single jurisdiction and returns a 1,500-word structured summary plus a reference to its full notes.

### Coding agent

A worker with sandboxed repository access and no network. Giving each worker its own tools and permissions is a secondary benefit of the pattern.

**How it works in practice**

- Works in an isolated copy of the repository and runs the tests itself.
- Returns a diff and the test results, not the whole working transcript.
- Its instructions come from the repository's own convention files as well as the lead agent.

**Watch out for**

- Two coding workers editing the same files will conflict; give each a separate area.
- A worker may make a test pass by weakening the test; review changes to tests.

**Example**

One worker implements the data loader while another writes the report template; neither can reach the network or the other's files.

### Reviewer agent

Read-only, so it cannot change anything by accident. An independent check reduces the weak-verification failure.

**How it works in practice**

- Receives the draft and the acceptance criteria, and returns a list of gaps and errors.
- Has read-only tools, so its role is enforced by permissions, not by instruction.
- Using a different prompt, or a different model family, reduces shared blind spots.

**Watch out for**

- Instances of the same model share the same blind spots; a same-model reviewer reduces variance, not bias.
- A reviewer with no criteria tends to approve.

**Example**

The reviewer checks each jurisdiction entry against the schema and flags two with no source for the data-protection claim.

### Data agent

Runs read-only queries and returns a handle to the result table plus a short summary, so large data never enters the lead agent's context.

**How it works in practice**

- Runs queries with the requesting user's permissions through a read-only tool.
- Stores the full result and returns a handle plus the key figures.
- Includes the query it ran, so the numbers can be reproduced.

**Watch out for**

- A plausible but wrong query gives confident wrong numbers; pair it with a reconciliation check.
- Returning raw tables to the lead agent defeats the purpose of isolation.

**Example**

It returns 'Region totals computed; 4 regions; table handle T-17; query attached' instead of several thousand rows.

### Artefact store

Workers write their full findings here and pass back references. This avoids the game of telephone, where the lead agent paraphrases the detail away.

**How it works in practice**

- A shared file system or object store that every worker can write to.
- Workers return lightweight references; the lead agent fetches detail only when it needs it.
- Stored findings give the citation pass something concrete to check against.

**Watch out for**

- A free-for-all shared scratchpad invites workers to overwrite or interfere with each other.
- Without naming conventions, the lead agent cannot find what it needs.

**Example**

Each jurisdiction worker writes findings/<jurisdiction>.json and returns that path with its summary.

### Gap check and synthesis

The lead agent checks coverage against the plan, sends follow-up workers for gaps, then merges the findings into one draft.

**How it works in practice**

- Compare returned findings against the plan and the output schema to find what is missing.
- Dispatch small follow-up workers for specific gaps instead of restarting.
- Merge the findings into one draft, pulling detail from the store where summaries are too thin.

**Watch out for**

- Synthesis loss: the crucial detail is dropped when findings are compressed.
- Contradictions between workers need resolving, not averaging.

**Example**

Two jurisdictions came back without procurement rules; two follow-up workers are sent with exactly that question.

### Citation and verification pass

A separate pass checks every claim against the stored sources and flags the ones that are unsupported.

**How it works in practice**

- A separate step, often a separate agent, walks through the draft claim by claim.
- Each claim is matched to a stored source passage, or flagged as unsupported.
- For high-stakes work, a person reviews the flagged items before release.

**Watch out for**

- Skipping this step is the 'weak verification' failure: a confident but wrong final output.
- A citation that exists is not the same as a citation that supports the claim.

**Example**

The pass finds that one enforcement date is not in the cited page; the claim is marked for an analyst to check.

### Merged result

A cited report. Anthropic measured multi-agent systems at about 15 times the tokens of a chat, so the task must be valuable enough to justify the cost.

**How it works in practice**

- The final output carries its sources and notes any gaps that remain.
- Parallel workers cut wall-clock time even though total tokens rise.
- Compare the result against a single agent given the same token budget to confirm the architecture earns its cost.

**Watch out for**

- If a single agent with more tokens or several attempts matches the result, the extra agents add only complexity.
- Cost per task can swing widely; watch the distribution, not the average.

**Example**

For a document that informs policy, ten times the tokens for materially better coverage is a good trade. For a quick answer it is not.

### When to use this pattern

The gate for adopting it: a workflow or a single agent falls short, the sub-questions are independent, the material exceeds one context, the value justifies the cost, and you can trace and evaluate the result.

**How it works in practice**

- Work through the five checks in order and stop at the first 'no'.
- Anthropic's own account says the pattern excels with heavy parallelisation, information beyond one context window, and many complex tools.
- Have tracing and evaluation in place first; without them you cannot tell whether the extra agents help.

**Watch out for**

- Teams adopt multi-agent designs because they are fashionable, then fight coordination problems the task never required.
- Improving the single agent's tools and context management is often the cheaper fix.

**Example**

A weekly research digest across many sources passes all five checks. A helpdesk reply does not pass the second.

### Common failures (MAST)

A Berkeley study of seven multi-agent frameworks found 14 failure modes in three groups: specification issues, misalignment between agents, and weak task verification.

**How it works in practice**

- Specification issues: disobeying the task or role, repeating steps, not knowing when to stop.
- Inter-agent misalignment: withholding information, ignoring other agents' input, failing to ask for clarification, drifting off task.
- Task verification: ending early, verifying incompletely or verifying incorrectly.
- The study released more than 1,600 annotated failure traces, which can train a classifier for your own transcripts.

**Watch out for**

- Failures often arise from the interaction between agents, so they are invisible without end-to-end traces.
- Each added agent adds variance; small prompt changes can shift the whole system.

**Example**

Classifying a week of failed runs by these three groups shows most are vague delegation, which points at the lead agent's prompt, not the workers.

