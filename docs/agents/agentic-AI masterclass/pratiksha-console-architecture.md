# Pratiksha agent console: architecture and rollout

**Design proposal · 29 November 2026 · Pilot: SS Plaza**

Pratiksha is the point of contact for staff and the coordinator at the center of the console. Operations owns tickets, checklists, service deadlines, and site verification. Procurement owns sourcing, rate checks, purchase requests, and follow-up on approvals. They can work on the same case while remaining accountable for different outcomes.

The [six architectural patterns](six-agent-patterns.md) explain how to divide responsibilities. The [agent harness notes](agent-harness.md) trace a single request through execution, verification, and evaluation. The first design question is whether a site manager can see what happened, who owes the next action, and what evidence supports it.

## One case through the system

Consider an illustrative SS Plaza checklist that flags a failed sensor. Operations opens a site ticket. If a replacement is needed, Pratiksha coordinates a handoff to Procurement with the specification, site, ticket reference, and requested date. If site maintenance can fix it directly, the ticket stays with Operations.

Procurement retrieves the relevant Zoho correspondence and checks for an existing order. A request for approval proves only that someone asked. When an authorized buyer approves the purchase, the case records the decision and evidence. Once delivery is confirmed, Operations checks installation and closes its ticket. Until then, the console can show “PO issued” and “site issue open” at the same time.

## What to reuse

| Existing reference | Architectural decision |
|---|---|
| [Agent console](../../../frontend/components/agents/AgentConsole.tsx) | Extend the existing roster, configuration, activity, credential, and Shadow promotion flows. The Command Center and agent dashboard must edit and inspect the same agent records. |
| [Agent runtime recorder](../../../backend/lib/agents/runtime.ts) and [orchestration assessment](../../AGENT_ORCHESTRATION_ASSESSMENT.md) | Reuse run and step telemetry. The recorder tolerates write failures. Persist pending approvals and action decisions durably before execution so recovery never depends on telemetry alone. |
| [Credential store](../../../app/api/agents/credentials/secretStore.ts) and [shared provider keys](../../../backend/lib/llm/providerKeys.ts) | Review existing secret storage and shared credential behavior before extending dashboard model selection. Confirm production scope and rotation behavior in the pilot. |
| [Zoho Mail reader](../../../backend/services/zohoMailService.ts) and [Books PO service](../../../backend/services/zohoService.ts) | Retrieve source messages and order details through authorized connectors. Before enabling PO writes, address vendor registration matching, site, delivery address, duplicate protection, terms, and invoice attachment. |
| [Agent doctrine](../../AGENT_DOCTRINE.md) and [runbook](../../AGENT_RUNBOOK.md) | Use deterministic rules for deadlines, permissions, and approvals. Evaluate model judgments on known cases before giving them operational consequences. |

## Components and authority

| Component | Owns |
|---|---|
| Console and configuration service | Agent identity, reporting manager, instructions, goals, site scope, brain, tool grants, handoff rules, mode, and memory policy. Authorized admins draft, test, publish, and revert versions. Prevent reporting cycles. A reporting relationship grants no data access. |
| Pratiksha and the case coordinator | Receive requests, load authorized context, route work, record the current owner and deadline, and resume after replies or approvals. Handoff rules specify a trigger, destination, evidence, expected response, and escalation owner. Bound retries and repeated handoffs. |
| Specialist brains | Interpret evidence and propose a typed next action. Each run records the published instructions and model used. Use a smaller model or ordinary code for simple extraction if it passes the same examples. A failed model call leaves work pending with an explicit reason. |
| Tool execution service | Recheck organization, site, allowed action, effective mode, approval, and current case state at execution time. Reuse authorized FMS and Zoho tools. A stable action ID plus reconciliation with the destination prevents retries from duplicating an order. Use an isolated, short-lived worker if an analysis job needs to execute generated code. |
| Case and memory store | Keep evidence references, verified changes, open questions, handoffs, human decisions, and pending actions. Give every event a case ID, time, source, and actor. The timeline drives the dashboard and read-only replay. |

**Models and keys.** Admins can paste and test a provider key through the dashboard, then select the saved connection and model per agent. Store credentials encrypted on the server. Return a masked identifier and keep raw keys out of prompts, logs, exports, and replay. Support replacement and revocation. Changing the model preserves the agent's case history. Test a model or instruction change against a saved case before publishing it.

**Shadow and Live.** Start new agents in Shadow. They may read authorized data and log hypothetical actions, including estimated or measured model cost. Only actual evidence updates verified business history. A business write requires both the site and agent to be Live, plus permission and any required human approval. Changing to Live never sends old shadow proposals automatically. Pausing blocks new dispatches and shows in-flight actions until their outcome is known. A mixed-mode handoff leaves a named owner for the real open work.

## Memory and source data

| Memory | What persists | Review and access |
|---|---|---|
| Working memory | Current task, evidence under review, last completed step. | Scoped to the run or case. Expire temporary material after its agreed retention period. |
| Shared case history | Verified events, owner, due date, Zoho message or PO ID, and FMS ticket reference. | A handoff shares only evidence the recipient is allowed to read. Recheck permissions when retrieving or displaying it. |
| Reusable knowledge | Confirmed site facts and approved procedures with provenance, review date, and scope. | Corrections supersede earlier facts. A one-off purchase instruction stays within the case unless an authorized owner promotes it. |

Zoho remains the source for original emails. Retrieve mail and quoted replies on demand, and track changes on open cases so an agent can notice a missed deadline even when no new email arrives. Apply the same evidence model to authorized WhatsApp exports and project records. Summaries link back to sources and mark missing evidence. Search across older cases can be added when pilot questions show where simple references and filters fall short.

## Operator experience

- **Command Center:** Pratiksha sits in the center. Filter by site or case. Select an agent to inspect its work, or a link to see the condition, evidence, sender, receiver, and next action. Animate recorded events. Provide the same interactions in a keyboard-accessible list and timeline.
- **Agent dashboard:** Show active work, blockers, mode, model, and recent actions on each card. Add agents, edit instructions and reporting lines, set tools and handoffs, inspect memory, and replay scenarios. Changing the reporting manager changes escalation routing independently of peer handoffs.
- **Oversight:** Show activity, failures, cost, and time waiting. Compare today's tickets with earlier cases and produce weekly reports from verified events. Humans award stars. Keep the first-to-five goal visible once the team agrees on scoring rules.

## Phased delivery and exit checks

| Phase | Scope | Demonstration before moving on |
|---|---|---|
| 1. Design and inventory | Map screens and existing runtime, permissions, models, connectors, and storage. Confirm SS Plaza owners and approval boundaries with staff. | Walk through a local repair, a purchase handoff, and an approval that remains unanswered. Each state has a next owner. |
| 2. Playable prototype | Use fixtures and dummy keys. Build the interactive graph, inspector, dashboard, and scenario replay. | An operator adds a Checklist agent reporting to Operations, edits its instructions and handoff condition, and replays both the matching and nonmatching cases. |
| 3. Durable configuration | Persist published versions, provider connections, scoped grants, mode switches, pending approvals, and memory policies. | Verify tenant and site isolation, cycle rejection, key masking, and restart during an approval wait. Changing model or manager preserves open cases. |
| 4. SS Plaza in Shadow | Read a small set of authorized cases, show evidence, compare proposed actions with human decisions, and measure usage and cost. | Staff can trace each claim to a record. Missing approvals remain unknown. Simulation, replay, and retries produce zero operational writes. |
| 5. One Live handoff | Enable the internal replacement request and return-to-site check first. Gate Books drafting separately. | A retry creates one request. Pausing stops pending dispatch. A PO mismatch reaches a buyer. The site ticket stays open until verification. |
| 6. Evaluate and expand | Review recurring delays, weekly reports, SLA outcomes, human feedback, and cost before adding sites or tools. | A manager can explain and reproduce a routing decision and identify a practical improvement from the evidence. |

**Decisions still needed:** Who can approve each spend level and go-live change? Who covers absences? Which event starts each SLA? Which verified facts may be shared across sites, for how long, and who reviews them? What earns a star? Assign owners to these questions before the affected pilot action goes Live.
