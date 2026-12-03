# 5. Inference economics

[Archive index](README.md)

What each answer costs, and whether it is worth it.

The discipline of optimising token use, caching, model selection, latency and cost so that each outcome is worth what it costs.

**Analogy**

getting maximum value from your budget.

**Where it appears**

beside the gateway. It is not a step in the request path; it prices every call that passes through.

![Inference cost model diagram: input tokens split into cache read, cache write and uncached, feed model tier and output tokens into cost per call, times steps per run, giving cost per outcome. Below, eight cost levers ranked by typical impact.](economics.png)

Input tokens split by cache status, are priced by model tier, add output tokens, and are multiplied by the number of steps before being divided by successful outcomes.

## How it works

- Models bill per token, with output priced several times above input.
- An agent re-sends its growing transcript at every step, so input tokens grow roughly with the square of the step count.
- Anthropic measured agents at about 4 times the tokens of a chat, and multi-agent systems at about 15 times.
- The number that matters is cost per successful outcome, including failed runs and human review.

## The main levers

- Prompt caching: on Anthropic's API a cache read costs 0.1 times the input price; a write costs 1.25 times (5 minutes) or 2 times (1 hour). Other providers differ.
- Model routing: use the smallest model that passes your evaluations for each step.
- Context discipline: retrieve, summarise, clear stale results, delegate.
- Batch processing for work that can wait, often at about half price.

## How it fails

- A timestamp or reordered tool list at the top of the prompt breaks the cache.
- A cheaper model with a lower success rate costs more per outcome.
- One runaway agent costs hundreds of times the median run.
- Spend nobody can attribute to an app or team.

## What to measure

- Cost per successful outcome by use case.
- Cost per run: median, 90th and 99th percentile.
- Prompt-cache hit rate and share of traffic by model tier.

## What to do now

- Record tokens and cost per call before optimising anything.
- Fix caching first: stable content first, volatile content last.
- Move non-urgent work to batch.
- Set per-run, per-key and per-day budgets.

## Interactive diagram details

### Cost per outcome

The number that matters. Run cost plus human review time, divided by successful outcomes. Failed runs still cost money, so a cheaper model with a lower success rate can cost more per outcome.

**How it works in practice**

- Divide total spend on a task type by the number of tasks completed successfully.
- Include failed and retried runs in the spend, because you paid for them.
- Track it per task class, since averages across very different tasks mislead.

**Watch out for**

- Cost per token can fall while cost per outcome rises, if the agent takes more steps or fails more often.
- Leaving human review time out of the figure flatters the agent.

**Example**

If 100 runs cost R400 in total and 80 succeed, the cost per resolved task is R5, not R4.

### Input tokens

Tools, system prompt, history and the new turn. Order them from most stable to least stable so the provider's cache can reuse the prefix.

**How it works in practice**

- Everything the model reads on a call: system prompt, tool definitions, history and tool results.
- In an agent, the whole transcript is re-sent on every step, so input grows with each one.
- Input usually dominates agent cost, often by a wide margin over output.

**Watch out for**

- Total input across a run grows roughly with the square of the number of steps if nothing is trimmed.
- Large tool definitions are paid for on every call, whether or not the tools are used.

**Example**

A 30-step run whose context grows by 2,000 tokens per step reads about 930,000 input tokens in total, not 60,000.

### Cache read (hit)

On Anthropic's API a cache read is billed at 0.1 times the base input price on most models, and 0.05 times on some newer ones. Other providers have their own rates.

**How it works in practice**

- When the start of a prompt matches a prefix the provider has already processed, that part is billed at a fraction of the normal input price.
- On Anthropic's published pricing a cache read costs 0.1 times the base input price.
- Hits also reduce latency.

**Watch out for**

- Any change early in the prompt, even a timestamp, breaks the match for everything after it.
- Caches expire; a pause longer than the time-to-live means paying to write again.

**Example**

An agent with a 20,000-token stable prefix pays for the equivalent of 2,000 tokens of it on each later step.

### Cache write

A premium paid once: 1.25 times the input price for a 5-minute cache, or 2 times for a 1-hour cache, on Anthropic's API. It pays off after one read (5 minutes) or two reads (1 hour).

**How it works in practice**

- The first call that stores a prefix pays a premium over normal input.
- On Anthropic's published pricing the write costs 1.25 times base input for a 5-minute cache and 2 times for a 1-hour cache.
- The premium is recovered after one or two reads.

**Watch out for**

- Writing a cache that is never read again costs more than not caching.
- Other providers price and trigger caching differently; check each one.

**Example**

With a 1.25 times write and 0.1 times read, two calls cost 1.35 units instead of 2, so caching pays from the second call.

### Uncached input

Billed at the full input price. A timestamp or a reordered tool list near the top of the prompt pushes everything after it into this bucket.

**How it works in practice**

- The part of the prompt that is new on this call: the latest tool result, the latest message.
- It is billed at the full input price.
- Keeping the changing content at the end of the prompt keeps this part small.

**Watch out for**

- Putting dynamic content at the top of the prompt turns everything into uncached input.
- Verbose tool results are the usual source of growth.

**Example**

Moving the current date from the first line of the system prompt to the last message restores cache hits on the rest.

### Model tier (routing)

Tiers differ in price by roughly an order of magnitude. Use small models for easy steps and frontier models for hard reasoning, or escalate when a check fails. A stronger model that finishes in fewer steps can be cheaper per outcome.

**How it works in practice**

- Prices between the smallest and largest models differ by an order of magnitude or more.
- Route by task difficulty: small models for classification, extraction and routing; large ones for planning and hard reasoning.
- Use evals to find the cheapest model that passes for each task class.

**Watch out for**

- A cheaper model that takes more steps or fails more often can cost more per outcome.
- Mixing models in one agent run can break prompt caching, which is per model.

**Example**

Workers in a multi-agent system run on a small model while the lead agent uses a large one.

### Output tokens

Priced several times above input. Reasoning tokens usually bill as output, so set reasoning budgets by task class.

**How it works in practice**

- Everything the model writes, including tool-call arguments and any reasoning tokens billed as output.
- Output is typically priced several times higher than input per token.
- It also drives latency, because tokens are generated one at a time.

**Watch out for**

- Extended reasoning can multiply output tokens without any visible change in the answer.
- Asking for a long explanation alongside every tool call adds cost at the highest rate.

**Example**

Asking for a JSON object with five fields instead of a prose paragraph cuts output tokens by more than half.

### Cost per call

Four token buckets multiplied by their prices, plus tool and infrastructure cost.

**How it works in practice**

- Sum of four parts: uncached input, cache writes, cache reads and output, each multiplied by its price.
- The gateway computes it for every call and attaches it to the trace.
- Watching the mix of the four parts tells you which lever to pull.

**Watch out for**

- The average hides the tail; a few very long calls can dominate spend.
- Tool costs, such as search APIs or code execution, are separate and easy to forget.

**Example**

A call with 30,000 cached input tokens, 2,000 new input tokens and 500 output tokens is dominated by the output and new input, not the cached part.

### Steps per run

An agent re-sends its growing transcript at every step, so total input grows roughly with the square of the step count. Anthropic measured agents at about 4 times the tokens of a chat and multi-agent systems at about 15 times.

**How it works in practice**

- The number of model calls an agent makes to finish a task.
- Cost per run is roughly cost per call times steps, with later calls costing more because the context is longer.
- Better tools and clearer instructions reduce steps more than prompt tweaks do.

**Watch out for**

- Multi-agent systems multiply this: Anthropic reported about 15 times the tokens of a chat for its research system.
- Retries and loops inflate steps without adding value.

**Example**

Replacing three narrow tools with one task-shaped tool cuts a typical run from 14 steps to 9.

### Lever 1 · Prompt caching

Usually the largest lever for agents, because almost all of each step's input was already sent on the previous step. Keep prefixes stable and measure the hit rate.

**How it works in practice**

- Order the prompt from most stable to least: tool definitions, system prompt, documents, then conversation.
- Mark cache breakpoints where the provider requires them.
- Monitor the cache-hit rate as a first-class metric.

**Watch out for**

- Compaction or editing early context invalidates the cache from that point.
- Changing the tool list mid-run breaks the cache.

**Example**

An agent that was paying full price for a 25,000-token prefix on every step moves to a 90% discount on it after reordering the prompt.

### Lever 2 · Model routing

Use the smallest model that passes your evaluations for each step. Test routing on hard cases, not only on average quality.

**How it works in practice**

- Classify tasks by difficulty and send each class to the cheapest model that passes its evals.
- Use a cascade where a cheap first attempt can be checked.
- Review the routing table whenever new models or prices arrive.

**Watch out for**

- Without evals, routing is guesswork and quality drops silently.
- Escalation rates above about half usually mean the cascade is not paying for itself.

**Example**

Sending 70% of traffic to a model at a tenth of the price cuts the blended bill by about 63%.

### Lever 3 · Trim context

Retrieve the relevant passages, summarise tool results, clear stale output and delegate noisy sub-tasks.

**How it works in practice**

- Truncate and summarise tool results before they enter the transcript.
- Clear old tool results once they have been used.
- Load tool definitions and documents only when the task needs them.
- Push bulky sub-tasks into a subagent with its own context.

**Watch out for**

- Over-trimming removes the detail the agent needs later, which costs extra steps.
- Trimming early context breaks the prompt cache; trim at the end where possible.

**Example**

Returning the top 20 rows and a file handle instead of 5,000 rows removes most of a run's input tokens.

### Lever 4 · Output control

Reasoning budgets, structured output and sensible length limits.

**How it works in practice**

- Ask for structured output with a schema.
- Set a sensible maximum output length for each task.
- Set reasoning effort per task instead of leaving it at maximum everywhere.

**Watch out for**

- A limit set too low truncates answers mid-sentence or mid-JSON.
- Cutting reasoning on hard tasks lowers success, which raises cost per outcome.

**Example**

A classification step is limited to a single label instead of a paragraph of justification.

### Lever 5 · Batch API

Asynchronous processing at a discount, commonly around half price, for work that can wait hours.

**How it works in practice**

- Work that does not need an immediate answer is submitted as a batch and returned within hours.
- Major providers price batch requests at about half the normal rate.
- It suits evals, bulk classification, summarisation and back-fills.

**Watch out for**

- It is unsuitable for interactive use or for multi-step agents that need each result before the next call.
- Batch results need their own error handling and reconciliation.

**Example**

A nightly job that summarises 10,000 maintenance records runs as a batch at roughly half the cost.

### Lever 6 · Response cache

Exact-match reuse is safe for repeats. Semantic reuse needs evaluation per use case.

**How it works in practice**

- Store whole answers at the gateway for repeated or near-identical requests.
- Use exact matching first; add semantic matching only where the risk is acceptable.
- Scope by tenant and set a time-to-live.

**Watch out for**

- Semantic matches can return an answer to a different question.
- Agent steps rarely repeat exactly, so the benefit is mostly for question-answering.

**Example**

A helpdesk assistant answers recurring policy questions from cache and calls the model only for new ones.

### Lever 7 · Self-hosting

Running open-weight models on your own GPUs wins only at high, steady volume, and only once engineering and idle capacity are counted.

**How it works in practice**

- Run open-weight models on your own or rented GPUs.
- Cost becomes largely fixed, so it falls per token as utilisation rises.
- It also addresses data-residency requirements that an external API cannot.

**Watch out for**

- At low or bursty utilisation it costs more than an API, once engineering time is counted.
- You take on serving, scaling, upgrades and evaluation of each new model yourself.

**Example**

A steady, high-volume classification workload on restricted data is a good candidate; an occasional research agent is not.

### Lever 8 · Budgets

Caps per run, per key and per day. The cheapest insurance against a runaway loop.

**How it works in practice**

- Set step, token and spend limits per run in the harness, and per key at the gateway.
- Alert at a soft threshold and stop at a hard one.
- Review every run that hits a limit.

**Watch out for**

- Budgets cap the damage but do not reduce the normal cost; they complement the other levers.
- Limits set too tightly cut off legitimate work and push users to work around them.

**Example**

A per-run cap of 300,000 tokens turns a runaway loop from a four-figure surprise into a logged failure.

