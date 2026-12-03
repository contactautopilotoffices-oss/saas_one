# Agentic AI Architecture Explorer

[Published source](https://heinrichmuller.github.io/Agentic-AI-Architecture-Explainer/) · [Interactive snapshot](index.html) · [Structured extraction](data.json)

Snapshot captured 29 November 2026. This reference preserves the publisher’s explanations and illustrative examples. The numbering follows the original explorer.

![Architecture overview](overview.png)

## Contents

- [Agentic loops](loop.md)
- [MCP (Model Context Protocol)](mcp.md)
- [Subagents and multi-agent systems](agents.md)
- [AI gateway](gateway.md)
- [Inference economics](economics.md)
- [Evals](evals.md)
- [Guardrails](guardrails.md)
- [Observability](observability.md)
- [Agent harness](harness.md)

## Overview diagram hotspots

### 9 · Agent harness · open

[Related concept](harness.md)

### 7 · Guardrails · open

[Related concept](guardrails.md)

### Input

Whatever starts a run: a person's message, an API call, sensor data, an event or a scheduled trigger. The harness authenticates the caller, loads instructions and memory, and starts the run with budgets.

**How it works in practice**

- Triggers include a chat message, an API call, a file arriving, a sensor reading, an event from another system or a schedule.
- The harness authenticates the caller and records whose permissions the run will use.
- It attaches a trace ID, a budget and a task type before anything reaches the model.

**Watch out for**

- Input that arrives without an identified user leaves the agent acting with its own, usually broader, access.
- Scheduled and event-driven runs have nobody watching, so they need tighter permissions.

**Example**

A fleet manager types a question; the run starts with her identity, a 40-step limit and read-only data access.

[Related concept](harness.md)

### Perception layer

Parses, classifies and normalises the input before the supervisor sees it. Input guardrails act here: injection and jailbreak detection, redaction of personal data, and scope and size limits. This block comes from the original architecture diagram; the report covers it under guardrails.

**How it works in practice**

- Converts raw input into something the agent can work with: text extracted from documents, speech transcribed, images described.
- Classifies the request by intent and data class, which later drives routing and policy.
- Runs input guardrails: injection detection, redaction of personal data, size and scope limits.

**Watch out for**

- Extraction errors, such as a misread scanned table, flow silently into everything after.
- Uploaded files are untrusted content and may carry hidden instructions.

**Example**

A scanned invoice is converted to text, an ID number in it is masked, and the request is tagged 'finance, internal'.

[Related concept](guardrails.md)

### Memory

Short-term memory is the working state and conversation held in the context window. Long-term memory persists across sessions: stored facts, vectors and lessons the agent writes after a run. The supervisor reads from it and writes back to it, because the model itself remembers nothing between calls.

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

- At the start of a run the harness loads the relevant long-term memories into short-term memory.
- During the run the supervisor reads and writes memory through tools.
- At the end it saves what is worth keeping; when the window fills, it compacts.
- The two-way arrow in the diagram shows exactly this: read before acting, write back after.

**Watch out for**

- Memory poisoning: a wrong or malicious entry is trusted by every later run.
- Stale entries override current facts unless they are dated and pruned.
- Memories about people are personal data and need access control and retention rules.

**Example**

Short-term: the last 20 turns and the current plan. Long-term: 'this user wants tables, not prose' and 'region table uses veh_id'. Compaction: steps 1 to 30 replaced by a 400-word summary at 80% of the window.

[Related concept](harness.md)

### Planning

Breaks the goal into sub-tasks and keeps a written plan that the agent updates after each result. It re-plans when a step fails. This is the Plan phase of the agentic loop, and the plan gives reviewers something to read before any action is taken.

**How it works in practice**

- The agent writes the plan as a to-do list or file and updates it after each result.
- It can choose a reasoning style to suit the task: step by step, plan first then execute, or explore alternatives.
- On sensitive tasks the plan is shown to a person for approval before any action.

**Watch out for**

- A plan that is never revised goes wrong at the first surprise.
- Long tasks drift from the goal unless the plan restates it.

**Example**

The plan lists five steps; after finding decommissioned vehicles in the data, the agent inserts a filtering step.

[Related concept](loop.md)

### Instructions

Prompt templates plus versioned files, such as AGENTS.md and skills, that carry project conventions and procedures. They are reviewed like code. Treat instruction files from untrusted sources as untrusted, because they can carry injected instructions.

**How it works in practice**

- A system prompt sets the role, rules and tone.
- Project files, such as AGENTS.md, add conventions; skills add procedures that load only when needed.
- They are kept in version control and changed through review.

**Watch out for**

- Instruction files from sources you do not control can carry injected instructions.
- Every line is paid for on every call; long files also bury what matters.

**Example**

A convention file states which database is authoritative for vehicle status, ending a recurring source of wrong answers.

[Related concept](harness.md)

### 3 · Multi-agent (supervisor) · open

[Related concept](agents.md)

### 3 · Multi-agent (agents) · open

[Related concept](agents.md)

### Action layer: tool execution

Runs tool calls on the agents' behalf. An action policy checks every call against an allow-list, validates its arguments and clearance, and requires human approval for irreversible writes. Calls run in a sandbox. Results are shaped and passed back up to the agents, which is the Observe phase of the loop.

**How it works in practice**

- Receives tool calls from the agents and checks each against the action policy.
- Runs approved calls in a sandbox with scoped, short-lived credentials.
- Sends calls out by two routes: built-in tools run by the harness, and external tools reached through MCP.
- Shapes the results and returns them to the agents.

**Watch out for**

- External writes are often irreversible; require approval.
- Tool results are untrusted content and the main route for indirect injection.

**Example**

A query runs immediately; a request to email the result outside the organisation pauses for approval.

[Related concept](guardrails.md)

### LLM providers

The models themselves: frontier, small and open-weight. This is the vendor's part of the system; everything else is yours. Every call reaches them through the AI gateway, which chooses the model and records the cost.

**How it works in practice**

- Frontier models handle planning and hard reasoning; small models handle routine steps; open-weight models can be self-hosted.
- They are stateless: each call sees only what the harness sends.
- Prices, limits and data terms differ by provider and change often.

**Watch out for**

- Depending on one provider exposes you to its outages and price changes.
- A new model version can change behaviour; re-run evals before adopting it.

**Example**

Planning uses a frontier model, classification a small one, and restricted data a self-hosted one, all through the gateway.

[Related concept](gateway.md)

### 4 · AI gateway · open

[Related concept](gateway.md)

### 5 · Inference economics · open

[Related concept](economics.md)

### 1 · Agentic loop · open

[Related concept](loop.md)

### Goal achieved?

The harness's verifier checks the supervisor's proposed answer against tests, schemas or acceptance criteria. A fail sends the agent back round the loop; a pass releases the answer. It verifies one answer inside the loop, whereas evals test whole versions before release.

**How it works in practice**

- The verifier checks the proposed answer against tests, schemas, reconciliation queries or written criteria.
- A pass releases the answer to the output checks.
- A fail returns the specific reason to the supervisor, which re-plans and goes round again.
- Budgets end the loop if the goal is never reached.

**Watch out for**

- With no verifier, the agent's own 'I'm done' is the only check.
- An agent may satisfy the check without doing the work, for example by editing the test.

**Example**

The count of vehicles in the answer does not match an independent count, so the answer goes back with that discrepancy noted.

[Related concept](loop.md)

### Output

The answer or completed action. It is released only after the goal check passes and output guardrails have checked it for harmful content, personal data and secrets.

**How it works in practice**

- Released after the goal check and the output guardrails.
- Can be an answer, a document, or a completed action in another system.
- Should include its evidence: sources, the query used, tests passed.

**Watch out for**

- An output that passed the filters is not thereby correct.
- Rendered links and images can leak data through their addresses.

**Example**

The manager receives a ranked list of overdue vehicles with the query that produced it and a note of what was excluded.

[Related concept](guardrails.md)

### Built-in tools

Tools the harness runs itself, with no MCP involved: typically code execution in a sandbox and access to the working file system. They are still checked by the action policy. An agent usually has both kinds of tool, built-in ones and external ones reached through MCP.

**How it works in practice**

- Shipped with the harness: code execution, file read and write, shell and often web search.
- They run inside the harness's sandbox with no protocol in between.
- They are checked by the same action policy as external tools.

**Watch out for**

- Code execution is the most powerful tool an agent has; sandbox it and restrict the network.
- File access should be limited to a working directory.

**Example**

The agent writes a short Python script to total a column and runs it in the sandbox, instead of doing arithmetic in its head.

[Related concept](mcp.md)

### 2 · MCP · open

[Related concept](mcp.md)

### External tools (through MCP)

Systems outside the harness that the agent reaches through MCP servers: in this example APIs, databases, GitHub and email. MCP is the connection standard, not the tools themselves, and the same systems could also be reached without it. Read tools can run freely; write tools should be gated behind the action policy.

**How it works in practice**

- Each external system is wrapped by an MCP server that publishes its tools.
- The harness connects to approved servers, and their tools appear beside the built-in ones.
- Calls carry the user's identity, so the system's own access rules apply.

**Watch out for**

- Every connected server enlarges the context and the attack surface.
- Combining private data, untrusted content and an outbound channel creates the lethal trifecta.

**Example**

The GitHub server lets the agent open an issue; the email server's send tool requires approval.

[Related concept](mcp.md)

### 8 · Observability · open

[Related concept](observability.md)

### 6 · Evals · open

[Related concept](evals.md)

