# 8. Observability

[Archive index](README.md)

A record of what the agent did, why, and at what cost.

Tracking of execution traces, logs, failures, latency and costs so that teams can see what an AI system did and why.

**Analogy**

a flight recorder for AI agents.

**Where it appears**

the band along the bottom. Every step in the harness reports to it, and it feeds the evals.

![Observability pipeline diagram: a trace shown as a tree of spans for one agent run, with a list of span attributes, flows into an OpenTelemetry collector and out to dashboards, alerts, online evals and an audit store, with a feedback loop at the bottom.](observability.png)

One agent run produces a tree of spans, including the subagent's. The collector redacts and keeps every failed or expensive trace. Span names and timings are illustrative.

## How it works

- Traces: the tree of steps for one run, covering model calls, tool calls, subagents and guardrail checks.
- Logs and metrics: prompts, results, errors, tokens, cost and latency.
- Feedback: user ratings, escalations and automated quality scores attached to each trace.
- OpenTelemetry's GenAI conventions give common names for this data; they are still marked as in development.

## Design points

- An agent can return quickly and without errors and still be wrong; infrastructure metrics miss that.
- Carry one trace ID across subagents, tool calls and background work.
- Keep every failed, slow or expensive trace instead of sampling at random.
- Use four dashboards: health, quality, cost and safety, each linking to example traces.

## How it fails

- Dashboards stay green while answers are wrong.
- Subagents and tools show up as unlinked traces.
- Raw prompts with personal data kept indefinitely and widely readable.
- Traces that never feed back into evals.

## What to measure

- Share of agent runs traced end to end.
- Time to detect and resolve quality incidents.
- Online quality scores by use case; share of failures turned into eval tasks.

## What to do now

- Instrument every model, tool and agent call.
- Redact at source; set retention and access rules before data piles up.
- Attach user feedback to trace IDs.
- Review failed traces weekly and feed them into evals.

## Interactive diagram details

### Trace: one run as a span tree

Each row is a span: the agent run at the top, then model calls, tool calls, a subagent with its own steps, a guardrail check and an approval. Reading the trace shows where the agent's belief diverged from reality. Names and timings here are illustrative.

**How it works in practice**

- A trace records one run from start to finish; each step inside it is a span with a start time, a duration and attributes.
- Spans nest: the run contains agent steps, which contain model calls and tool calls.
- A trace ID is passed across services and subagents so everything joins up.
- Reading one trace top to bottom shows what the agent saw, decided and did.

**Watch out for**

- Subagents and tools that do not pass the trace ID on leave gaps.
- Logging only the final answer makes failures impossible to explain.

**Example**

A slow run's trace shows 40 seconds spent in a single database tool call, not in the model.

### Span attributes

Common names under the gen_ai namespace: operation, provider, requested and actual model, tokens, finish reason, tool and agent. Add your own for user, tenant, cost and prompt version. Message content is opt-in and should be redacted.

**How it works in practice**

- Each span carries structured fields: model name, token counts, cost, latency, tool name, arguments, outcome.
- The OpenTelemetry GenAI semantic conventions define standard names for these.
- Add your own fields for task type, user group and release version.
- Content, such as prompts and results, is attached according to privacy policy.

**Watch out for**

- The GenAI conventions are still in development status, so names may change.
- Inconsistent attribute names across teams make shared dashboards impossible.

**Example**

Filtering spans by tool name and error status shows that one tool accounts for most failures.

### OpenTelemetry collector

Receives spans, removes personal data and applies tail sampling, which keeps every failed, slow or expensive trace instead of sampling at random.

**How it works in practice**

- Receives spans and metrics from the harness, gateway and tools.
- Processes them: batching, sampling, and redacting sensitive fields.
- Exports to one or more backends, which avoids lock-in to a single vendor.

**Watch out for**

- Sampling that drops failed runs removes exactly the traces you need; keep all errors.
- Redaction must happen before data leaves your network.

**Example**

The collector keeps every failed run and 10% of successful ones, and masks ID numbers before export.

### Dashboards

Four views: health, quality, cost and safety. Each chart should link to example traces; a dashboard that cannot drill down is only a reporting tool.

**How it works in practice**

- Show the health of the system over time: task success, cost per outcome, latency, steps per run, cache-hit rate, tool error rate.
- Break each measure down by task type, model and release.
- Link every chart to the underlying traces.

**Watch out for**

- Averages hide the tail; show percentiles.
- A dashboard nobody looks at is decoration; tie each chart to a decision.

**Example**

A step up in median steps per run on the day of a prompt change points straight at the cause.

### Alerts

Alert on symptoms users feel and on leading indicators: a drop in quality scores, a runaway-cost run, a surge in fallbacks, a collapse in cache hits.

**How it works in practice**

- Fire when a measure crosses a threshold: error rate, cost burn, latency, guardrail blocks, loop detections.
- Route to a named owner with a link to example traces.
- Tune thresholds from history to keep noise down.

**Watch out for**

- Too many alerts and all of them are ignored.
- Quality problems, such as wrong but well-formed answers, raise no error; they need online evals.

**Example**

An alert fires when daily spend reaches 150% of the weekly average by midday.

### Online evals

Judge models and rule checks score a sample of live traces every day. Trend the scores and alert on drops.

**How it works in practice**

- Score a sample of live runs automatically with code graders and model judges.
- Track the scores as time series beside the operational metrics.
- Send low-scoring runs to a review queue.

**Watch out for**

- Judges need calibrating against human labels, or the trend line is unreliable.
- Scoring everything is expensive; sample.

**Example**

A groundedness score computed on 5% of answers falls after a retrieval change, days before any complaint.

### Audit store

Raw content kept in a restricted, encrypted store with short retention; metadata kept longer. For regulated work, traces are the evidence of what the system did.

**How it works in practice**

- A durable, access-controlled record of what the agent did and on whose behalf.
- Holds inputs, tool calls, approvals and outputs for the required retention period.
- Supports investigations, compliance and requests to explain a decision.

**Watch out for**

- It concentrates sensitive data, so it needs stronger protection than ordinary logs.
- Retention and deletion rules still apply to it.

**Example**

Six months later an auditor asks why a work order was raised; the record shows the query, the data returned and who approved it.

### Feedback loop

User ratings, escalations and judge scores attach to trace IDs. A weekly review of failed traces turns them into eval tasks and harness fixes.

**How it works in practice**

- Failures found in traces become new eval tasks.
- Evals gate the fix, and the fix ships.
- Production traces confirm the fix worked.
- This cycle is how an agent improves after launch.

**Watch out for**

- Without an owner for the loop, traces pile up and nothing changes.
- Fixing individual cases by hand, without adding a test, lets them return.

**Example**

A weekly review picks the ten worst runs, turns each into a test, and tracks how many pass the following week.

