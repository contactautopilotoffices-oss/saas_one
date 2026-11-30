# Autopilot master architecture

**Proposed design for the SS Plaza pilot.** The organizational brain combines a verified property history, permission-aware retrieval, and Pratiksha's coordination loop. Models interpret evidence and propose the next step. FMS controls who may act, which tool executes, and what proves completion.

![Master diagram: operational sources feed case memory, Pratiksha coordinates four agents, and verified actions update the case](master-architecture.png)

[Editable vector diagram](master-architecture.svg) · [Gemini image prompt](master-architecture-gemini.md)

## From a message to a decision

1. **Capture the change.** An FMS event, scheduled PPM visit, staff request, Zoho message, document, or authorized WhatsApp export can start or update a case. A scheduled deadline check can wake an open case even when nobody sends a message. For audio or video, timestamped transcripts and relevant frames can serve as evidence if authorized for that case.
2. **Establish what the source actually says.** Normalize timestamps and units, remove repeated quoted text from the working copy, classify the request, parse relevant attachments, and extract claims. Resolve organization, property, asset, vendor registration, and case. Preserve uncertainty when two vendors share a name or sources disagree. A later email does not automatically supersede a signed document.
3. **Store the operational change once.** Keep the source message, contract, PO, or ticket in its authoritative system. In the case history store evidence references, event and observation times, actor, previous and new status, owner, and due date. Link only verified entity identities. A purchase request and an approved purchase are distinct events. Track intake progress and source IDs so rereading a thread does not create a second event.
4. **Assemble the right context.** Retrieve current authorized evidence from source systems and indexed documents using RAG (retrieval-augmented generation). Use explicit property, asset, contract, vendor, and PO relationships for multi-record questions. A run checkpoint remembers the pending action and expected response. Reviewed long-term facts have provenance, scope, and an expiry or review date. Historical summaries keep links to original evidence.
5. **Let Pratiksha coordinate.** The harness selects the goal, versioned instructions, allowed tools, and relevant context. Pratiksha plans, delegates, observes, and either verifies the result, waits for a named person, escalates, or stops at a budget limit. The model gateway resolves provider keys on the server, selects a configured model per agent, and tracks cost and latency. Use ordinary code for SLA calculations, identity checks, and approval gates; reserve model calls for interpretation.
6. **Execute and verify.** Specialists propose typed actions with expected outcomes. The server checks user and agent scope, action arguments, current record state, effective mode, and required approvals at dispatch. Use existing FMS and Zoho APIs or MCP tools. Apply idempotency and reconciliation to writes and bounded retries to reads. Save checkpoints across approval waits. Record an external receipt or site evidence before marking the corresponding task complete.
7. **Make the outcome useful.** Verified changes feed the case history, console, in-app notices, and daily comparisons with earlier cases. Trigger reminders ahead of SLA breaches, using text and then calls where configured. Weekly reports show aging work and owners. Year-end reporting compares verified promises and outcomes and computes elapsed intervals only where both timestamps exist. Show missing evidence separately.

## How the four specialists interact

Pratiksha is the common point of contact. Reporting lines govern escalation; handoff conditions govern who should help. Every handoff carries a case ID, evidence, a named next owner, a deadline when known, and a return condition.

| Agent | Owns | Example handoff |
|---|---|---|
| PPM | Preventive maintenance schedule, visit, report, and findings | A missed visit routes to Vendor for an ETA. A site-impacting fault routes to Operations even if the scheduled visit is complete. |
| Vendor | Contract scope, coverage evidence, attendance, commitments, and service report | Arrange a covered repair directly. If a replacement is excluded, send Procurement the specification and coverage evidence. Ask the contract owner if coverage is unclear. |
| Procurement | Sourcing, rate checks, authorized approval, PO, and supplier delivery commitment | Check existing orders, vendor registration, issuing branch, delivery site, and attachments. Send Operations the delivery evidence. Route spend exceptions to a buyer. |
| Operations | Service tickets, checklists, workaround, client updates, and restoration | An inbound client ticket can start the chain. Verify repair on site before closing; track client acknowledgement or payment separately where required. |

For example, the SS Plaza façade case had evidence of site acceptance. The reviewed mail did not establish payment or client closure. The brain should return all three statuses separately. This is an especially useful evaluation case for a model or prompt change.

## What the console controls

The Command Center shows Pratiksha, case owners, pending work, handoffs, and supporting evidence. The dashboard lets authorized admins add agents, set reporting lines, version instructions, choose models, manage masked provider connections, and configure tool grants and escalation rules. A new agent starts in Shadow. Live writes require both the site and agent to be Live. Promotion applies to new work, and replay never resends historical proposals. Human owners award stars under agreed scoring criteria.

Trace run and action IDs, sources, grants, model and instruction versions, approvals, outcomes, latency, and cost. Evaluate on known cases before promoting a change: covered versus excluded repair, ambiguous coverage, duplicate invoice, wrong vendor registration, stale delivery status, missing approval, and retry after an uncertain write. Telemetry alone cannot replace a durable approval or external receipt.

## Where the research and HR work fit

- **MeMo** is an optional experiment for stable relationships across many historical cases. Compare with direct retrieval on corrected or outdated records. Current contract, authorization, payment, and delivery decisions require current source evidence.
- **HyperHarness** is an optional experiment for choosing better evidence for a given role. A buyer and a site lead may need different records for the same issue. Personalization remains inside existing access boundaries.
- **ECHO** is the separate recruitment voice assistant. Shared speech, model-gateway, and audit infrastructure can serve it with HR-scoped tools, memory, and permissions. Recruitment records are outside the PPM–Vendor–Procurement–Operations case history.

## Design sources

The Nov 25 tech meeting, both Nov 27 meetings, SS Plaza procurement review, and AI agent ecosystem primer establish the operating goals, multi-agent routing, and evidentiary limits. The Stepier workflow illustrates vendor and delivery mismatches. The console references inform the operator and configuration views. The media guide informs timestamped extraction.

The masterclass provides the technical detail: [ingestion](email-ingestion-and-memory.md), [six patterns](six-agent-patterns.md), [harness](agent-harness.md), [nine-concept explorer](architecture-explainer/README.md), [MeMo](memo-memory-as-a-model.md), [worked retrieval example](memo-worked-example.md), [HyperHarness](hyperharness.md), [ECHO](recruitment-voice-build-brief.md), and the [console plan and rollout](pratiksha-console-architecture.md).
