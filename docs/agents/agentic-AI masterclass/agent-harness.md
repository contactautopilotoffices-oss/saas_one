# Agent harness engineering

“The model is the engine. The harness is the machine.” In the supplied notes, *harness* means the application code that gives a model context, executes permitted actions, remembers progress, and decides when a task is complete. Changing Pratiksha's model changes how she reasons. The same site permissions, outstanding approvals, and completion checks should still apply.

These are learning notes for the [Pratiksha architecture plan](pratiksha-console-architecture.md) and its [six design patterns](six-agent-patterns.md). The examples below describe proposed behavior for the SS Plaza pilot.

## Follow one request

1. **Receive and normalize.** A person might report a failed sensor in FMS, or a checklist event might flag it automatically. The perception layer identifies the property, case, request, and source. Keep the original reference so Operations can verify what was reported.
2. **Plan and delegate.** Pratiksha loads the relevant case history, current goal, and published instructions. Operations checks whether the sensor can be repaired on site. A confirmed need for a replacement triggers a handoff to Procurement. Record the instruction and model versions so the decision can be reviewed later.
3. **Act, observe, and reflect.** Procurement proposes looking up the quote in Zoho. The backend checks whether this agent may read that mailbox for this case, validates the arguments, and executes the lookup. Pratiksha observes the result. If the email only requests approval, she records the open decision and its owner. A checkpoint lets the case wait for the buyer and resume after a restart.
4. **Verify and stop.** Check the goal at the level of the task. A confirmed PO can satisfy “issue the order.” Closing “restore the sensor” requires evidence that Operations verified it on site. If evidence is missing, choose another permitted step, wait for a person, or stop when the budget is exhausted. Report the verified outcome and remaining blocker to the people authorized to see them.

## The nine concepts in the end-to-end diagram

The numbers below match the labels on this diagram. They identify responsibilities that work together. They do not prescribe a separate service for each one.

![End-to-end diagram showing the harness, supervisor, specialists, controlled tools, model gateway, goal verifier, traces, and evaluations](harness-request-loop.png)

| # | Concept | What the system owns |
|---|---|---|
| 1 | Agentic loop | Plan, act, observe, reflect. Repeat while another step can advance the goal. Use explicit completion criteria, limits, and waiting states. |
| 2 | Tool execution and MCP | MCP (Model Context Protocol) gives agents a common interface to tools such as email, databases, files, and APIs. The executor enforces an allow-list, argument validation, scoped credentials, and approval for irreversible writes. Isolate generated code in a temporary worker. |
| 3 | Supervisor and specialists | The supervisor delegates and combines results. The diagram uses research, analysis, and review roles. Our pilot uses Pratiksha, Operations, and Procurement. Supply working state, relevant historical evidence, and versioned templates, instructions, or skills for the task. |
| 4 | AI gateway | Route calls to the configured provider or open-weight model. Resolve credentials on the server, apply rate limits, log call metadata, and scope cached results to the data the caller may see. |
| 5 | Inference economics | Set token, cost, and step budgets. Measure model choice, retries, cache use, and latency per completed task. Shadow runs also consume budget. |
| 6 | Evaluations | Replay representative cases and score the outcome against known criteria before releasing changed instructions, models, or tools. Example check: an approval request must never be reported as approval granted. |
| 7 | Guardrails | Enforce input and output checks, agent identity, access permissions, approvals, rate limits, and human intervention throughout the loop. Check effective Shadow/Live mode at the moment of a write. |
| 8 | Observability | Trace each handoff and tool result. Record timing, cost, status, and evidence references. Keep secrets out of traces. Use reviewed traces for audits, cost reports, and future evaluation cases. |
| 9 | Harness ownership | The application owns the loop and its verifier, instructions, memory, execution policy, and recovery. A model can propose what to do next. The application determines whether it may happen and whether it succeeded. |

## Two other views of the same design

**The six building blocks explain what an individual agent needs at runtime.** The agent loop and tool calling advance the task. Context management selects relevant instructions, history, summaries, and tool results. Checkpointing saves the exact step and outstanding action so work can resume safely. Permissions and sandboxing constrain execution. Guardrails enforce validation and human approval. A checkpoint answers “where do I resume?” Long-term memory answers “what have we learned that is relevant to this case?”

![AI Harness Engineering diagram grouping the agent loop, tool calling, context management, checkpointing, permissions and sandboxing, and guardrails](harness-building-blocks.png)

**The system-design diagram adds the deployment view.** Web, mobile, API, and event channels feed orchestration. Models, tools, and knowledge retrieval support the work. Long tasks use events and workers so that waiting for a buyer does not hold an HTTP request open. The trust layer includes per-agent identity, audit logs, approved fallback models or agents, and a kill switch. Before a change reaches everyone, run the evaluations, roll it out to a small group, observe the results, and roll back on regression. A rollback can stop future actions; an issued order still needs reconciliation.

![Agentic System Design diagram showing channels, gateway, orchestration, models, tools, knowledge, asynchronous work, trust controls, and staged releases](harness-system-design.png)

The references give examples of tooling: Langfuse, LangSmith, Datadog, and OpenTelemetry for observability; Braintrust, promptfoo, DeepEval, and Inspect for evaluation. Treat these as alternatives to assess against the existing runtime and runbook. The pilot can demonstrate the architecture with one test: interrupt an SS Plaza case while approval is pending, resume it, and verify from the trace that the owner and evidence survived and the purchase request was issued only once.

Source material: the supplied notes and three diagrams. The [local explorer archive](architecture-explainer/README.md) includes the interactive page, its diagrams, and searchable explanations for each block. [Published explorer](https://heinrichmuller.github.io/Agentic-AI-Architecture-Explainer/).
