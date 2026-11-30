# 4. AI gateway

[Archive index](README.md)

One checkpoint for every model call.

A control point that centralises model routing, authentication, caching, rate limits and access controls for every AI request.

**Analogy**

a security checkpoint for AI requests.

**Where it appears**

between the supervisor and the model providers. Requests go out and responses come back through it.

![AI gateway diagram: three apps and MCP tool calls enter a 12-step request and response pipeline that connects to Anthropic, OpenAI, Gemini, in-region cloud and open-weight backends. Panels below cover routing strategies, three kinds of cache, policy by data class, the control plane and telemetry export.](gateway.png)

Every app, agent and tool call enters one pipeline: steps 1 to 6 run before the model is called, steps 7 to 12 on the way back.

## How it works

- Applications call one endpoint with a virtual key; provider keys never sit in application code.
- On the way in: authenticate, authorise the model, check the budget, run input guardrails, look in the cache, route.
- On the way back: stream the response, run output guardrails, count tokens and cost, log, update quotas.
- The same checkpoint can govern MCP tool calls and agent-to-agent traffic.

## Design points

- Routing can be static, weighted, fallback, latency-based, cost-based or by request difficulty.
- Three caches are easy to confuse: exact-match, semantic, and the provider's own prompt cache.
- Map data classes to allowed models and regions, for example personal data to in-region endpoints only.
- Where the gateway runs and where it stores logs matter as much as which models it reaches.

## How it fails

- It becomes a single point of failure.
- Fallback models silently give worse answers.
- Stored prompts turn the gateway's logs into a sensitive-data store.
- A shared cache returns one user's answer to another.

## What to measure

- Requests, tokens and cost by app, team, model and user.
- Error, fallback and cache-hit rates.
- Latency the gateway adds; share of traffic that bypasses it.

## What to do now

- Route all model traffic through one gateway in logging mode first.
- Replace provider keys with virtual keys tied to identities.
- Set token budgets, with hard stops for agent keys.
- Evaluate fallbacks and routers before turning them on.

## Interactive diagram details

### 1 · Authenticate key

Validates the virtual key or user identity. Provider keys stay inside the gateway and can be revoked centrally.

**How it works in practice**

- Each application, team or agent gets its own virtual key; the real provider keys stay inside the gateway.
- The key maps to an owner, a cost centre and a set of permissions.
- Keys can be rotated or revoked centrally without touching application code.

**Watch out for**

- One shared key for everything makes cost attribution and incident response impossible.
- Virtual keys still leak; give them expiry dates and scopes.

**Example**

The fleet assistant and the document drafter hold different keys, so a spike in spend can be traced to one of them within minutes.

### 2 · Authorise model

Checks which models and data classes this identity may use.

**How it works in practice**

- A policy table says which keys may call which models and which providers.
- Requests name an alias, such as 'default-large', and the gateway resolves it to a real model.
- Aliases let you swap the model behind an application without a code change.

**Watch out for**

- Changing what an alias points to changes behaviour for every caller; gate it behind evals.
- Without this step, any developer can route sensitive data to any provider.

**Example**

A team working with personal data is authorised only for models hosted in an approved region.

### 3 · Check token budget

Limits are set in tokens and currency, not requests per second, because the cost of one call varies by orders of magnitude.

**How it works in practice**

- Limits are set per key as requests per minute, tokens per minute and spend per day or month.
- The check happens before the call, using an estimate of the request's size.
- Soft limits raise an alert; hard limits reject the request with a clear error.

**Watch out for**

- A hard stop in the middle of an agent run can leave work half-done; return an error the harness can handle.
- Token-per-minute limits at the provider are shared across all your keys unless you partition them.

**Example**

A runaway loop hits its daily cap at 09:40 and is stopped; without the cap it would have run until someone noticed the invoice.

### 4 · Input guardrails

One place to run redaction, injection detection and content policy, instead of one per application.

**How it works in practice**

- Scans the prompt for personal data, secrets and known injection patterns before it leaves your network.
- Can redact, block or route to a different model depending on the data class.
- Applied once here, the same rules cover every application.

**Watch out for**

- Each check adds latency; run the cheap ones inline and the expensive ones in parallel.
- Pattern-based injection detection is easy to evade; treat it as one layer, not the defence.

**Example**

An ID number pasted into a prompt is masked before the request goes to an external provider.

### 5 · Cache lookup

Returns a stored response for an identical request or, if enabled, a similar one. Cache keys must include the tenant and user.

**How it works in practice**

- An exact-match cache returns a stored response when the same request has been seen before.
- A semantic cache matches requests that are similar in meaning, using embeddings and a similarity threshold.
- A hit skips the model call entirely, so it costs almost nothing and returns in milliseconds.

**Watch out for**

- A semantic cache set too loosely returns an answer to a different question.
- Cached answers go stale and can leak across users; scope the cache by tenant and set a time-to-live.

**Example**

The same policy question asked forty times a day is answered from cache thirty-nine times.

### 6 · Route or fall back

Chooses a backend by rule, cost, latency or load, and fails over on errors. A fallback model behaves differently, so test fallback chains like a release.

**How it works in practice**

- The router picks a backend by rule: cost, latency, load, data class or task difficulty.
- On an error or timeout it retries with backoff, then falls back to a second model or provider.
- Circuit breakers stop sending traffic to a backend that keeps failing.

**Watch out for**

- A fallback model behaves differently; prompts tuned for one may fail on the other.
- Automatic retries on a non-idempotent agent step can duplicate work.

**Example**

When the primary provider returns overload errors, traffic moves to the secondary within seconds and the user sees only a slightly slower answer.

### 7 · Stream response

Passes the streamed response through without buffering it.

**How it works in practice**

- Tokens are passed through to the caller as they arrive, which keeps time-to-first-token low.
- The gateway normalises different providers' streaming formats into one.
- It keeps counting tokens while it streams.

**Watch out for**

- Output checks on a stream must work on partial text or buffer it, which trades safety against responsiveness.
- A fallback part-way through a stream is hard to do cleanly.

**Example**

A chat interface shows the first words in under a second even though the full answer takes ten.

### 8 · Output guardrails

Checks the response for policy violations, personal data and secrets.

**How it works in practice**

- Checks the response for harmful content, personal data, secrets and schema violations.
- Can block, redact or ask the model to regenerate.
- For structured output, a schema validator is the cheapest and most reliable check.

**Watch out for**

- Blocking after the user has already seen streamed text is too late.
- Over-strict filters produce false refusals that users notice and resent.

**Example**

A response that includes an API key copied from a tool result is redacted before it reaches the user.

### 9 · Count tokens and cost

Records input, cached and output tokens and the cost, tagged by app, team and user.

**How it works in practice**

- Records input, output, cached-read and cache-write tokens separately, because each has a different price.
- Multiplies by the current price table and attaches the cost to the key, team and trace.
- Feeds the budget check and the cost dashboards.

**Watch out for**

- Price tables change; a stale table gives wrong numbers for weeks.
- Lumping cached and uncached input together hides whether caching is working.

**Example**

A report shows that one feature accounts for 60% of spend, almost all of it uncached input.

### 10 · Redact, log, trace

Writes the audit record. Redact before logging: the gateway's logs are themselves a sensitive store.

**How it works in practice**

- Writes a span for the call with model, tokens, latency, cost and outcome.
- Prompt and response content is logged according to policy: full, redacted or not at all.
- The trace ID links this call to the rest of the agent run.

**Watch out for**

- Logs of prompts become a store of sensitive data; apply retention and access control.
- Logging nothing leaves you unable to debug or audit.

**Example**

An auditor asks what the agent was told before it made a recommendation; the trace shows the exact prompt, with personal data masked.

### 11 · Update quota

Updates budgets so the next request sees current spend.

**How it works in practice**

- After the call, the actual token use is deducted from the key's budget.
- Counters are kept in a shared store so every gateway instance sees the same totals.
- Usage is rolled up per team for chargeback or showback.

**Watch out for**

- The pre-call estimate and the post-call actual differ; long outputs can overshoot a limit.
- Counters that are only eventually consistent can let short bursts through.

**Example**

A team sees it has used 70% of its monthly budget by the 15th and adjusts before it is cut off.

### 12 · Write cache

Stores the response for reuse where that is safe.

**How it works in practice**

- Stores the response under the request's key, with a time-to-live and a scope.
- Only responses that passed the output checks are stored.
- Requests that involve tools, personal data or random sampling are usually excluded.

**Watch out for**

- Caching a wrong answer repeats the mistake until it expires.
- Agent steps depend on changing state and rarely benefit from a response cache.

**Example**

A frequently asked question about leave policy is cached for 24 hours, scoped to the organisation.

### Applications

Chat apps, agents and IDE assistants all call one gateway endpoint with a virtual key or a user token.

**How it works in practice**

- Applications and agents call one OpenAI-compatible endpoint instead of each provider's SDK.
- They hold a virtual key and name a model alias.
- Switching provider becomes a gateway configuration change.

**Watch out for**

- Provider-specific features, such as particular caching or tool options, can be lost behind a common interface.
- Teams that bypass the gateway with direct keys undo its value; block direct egress.

**Example**

Five internal applications move to a new model on the same afternoon because only the alias changed.

### MCP tool calls

Tool traffic can pass the same checkpoint, under the same identity and policy as model calls.

**How it works in practice**

- Tool traffic can pass through the same control point as model traffic, or through a dedicated MCP gateway.
- The same identity, policy and logging apply.
- This gives one place to see everything an agent said and did.

**Watch out for**

- Model calls and tool calls have different risk profiles; do not apply only model-style checks to tools.
- Tool results flowing back are untrusted content.

**Example**

A trace shows the model call that chose a tool and the tool call that followed, under one ID.

### Model backends

Hosted model APIs, cloud-hosted versions, in-region endpoints and self-hosted open-weight models. They are interchangeable but not identical in quality, price, latency and data terms.

**How it works in practice**

- Typical backends are frontier APIs, small fast models and self-hosted open-weight models.
- Each has its own price, latency, rate limits and data-handling terms.
- The gateway hides those differences from applications.

**Watch out for**

- The same model name on two clouds can differ in version, limits and features.
- Self-hosted backends need their own capacity planning and monitoring.

**Example**

Classification goes to a small model, drafting to a frontier model, and restricted data to a self-hosted one.

### Routing strategies

Static, weighted or canary, fallback chain, latency-based, cost-based, or by a difficulty classifier. Evaluate every routing policy with the application's own test suite before enabling it.

**How it works in practice**

- Static rules: this task class always goes to this model.
- Cascade: try the cheap model first and escalate if a confidence or quality check fails.
- Learned routers predict which model is good enough for each request.
- Load-based routing spreads traffic across regions and providers.

**Watch out for**

- A cascade that escalates most of the time costs more than calling the large model directly.
- Routing changes quality as well as cost; measure both.

**Example**

If 70% of requests are handled by a model costing a tenth as much, the blended cost falls by roughly 60%, provided quality holds on evals.

### Three different caches

Exact-match is safe for repeated deterministic queries. Semantic caching answers a different question and must be tuned per use case. The provider's prompt cache is not a gateway cache; the gateway's job is to keep prompt prefixes stable so it keeps working.

**How it works in practice**

- Prompt cache (at the provider): reuses the processed prefix of a prompt, so repeated input is billed at a fraction of the normal price.
- Exact response cache (at the gateway): returns a stored answer for an identical request.
- Semantic cache (at the gateway): returns a stored answer for a similar request.

**Watch out for**

- They are often confused; the prompt cache still calls the model, the other two do not.
- Semantic caching carries the highest risk of a wrong answer.

**Example**

An agent with a long, stable system prompt benefits most from the prompt cache; an FAQ bot benefits most from the response cache.

### Policy by data class

For example: personal data goes only to in-region endpoints, public data to any approved model, and agent keys get hard daily caps. Redact before logging and keep log retention short.

**How it works in practice**

- Each request is tagged with a data classification, either by the application or by a classifier at the gateway.
- The policy maps each class to permitted models, regions, logging levels and retention.
- The rule is enforced centrally, so developers cannot get it wrong by accident.

**Watch out for**

- Mislabelled data defeats the policy; default to the stricter class when unsure.
- Policies written once and never tested drift from what the organisation believes they say.

**Example**

Public data may go to any provider with full logging; restricted data goes only to a self-hosted model with redacted logs.

### Control plane

Configuration, virtual keys, identities, policies as code, budgets and alerts. It is separate from the proxies that handle traffic and can be slower.

**How it works in practice**

- Holds the configuration: keys, budgets, aliases, routes, guardrail settings and price tables.
- Changes go through review and version control like code.
- It is separate from the data plane, which carries live requests.

**Watch out for**

- A bad configuration change affects every application at once; roll out gradually.
- Whoever controls the control plane controls every model call; restrict and audit access.

**Example**

A new routing rule is applied to 5% of traffic, watched for a day, then rolled out fully.

### Telemetry export

Traces with cost tags go to the observability stack, the security team's log system and chargeback reports. This is what makes cost attribution and audit possible.

**How it works in practice**

- Emits traces and metrics using OpenTelemetry, including the GenAI semantic conventions where supported.
- Sends them to the observability platform alongside the harness's own spans.
- Provides the token and cost figures that inference economics depends on.

**Watch out for**

- The GenAI conventions are still in development status, so attribute names can change between versions.
- Gateway telemetry alone shows model calls, not the agent's reasoning between them.

**Example**

A dashboard built on gateway metrics shows cost per team per day without any application changes.

