# Gemini prompt for the Autopilot architecture diagram

Attach the existing [master diagram](master-architecture.png) if you want Gemini to preserve its topology. Copy the prompt below.

```text
Design a technically accurate, landscape architecture figure titled “Autopilot agent system”. Subtitle: “Proposed architecture for SS Plaza”. Produce a single high-resolution diagram suitable for a technical review. Use a light background, dark text, clean rectangular boxes and short readable labels. Use a strong teal fill for Pratiksha. Give arrows space and a clear direction. The subject is software architecture, not a screenshot of a dashboard.

Organize the main figure into four bands, top to bottom:

1. SOURCES → INGESTION → CASE MEMORY
Sources: FMS tickets, checklists and PPM; vendor contracts; Zoho Mail and Books; authorized WhatsApp exports, files and meetings.
Ingestion: normalize and classify → parse attachments → match property, asset, vendor and case → validate, deduplicate and link evidence.
Case memory: Supabase case events and evidence references; permission-aware RAG over current sources; run checkpoints; reviewed long-term knowledge. Leave original emails and POs in Zoho.

2. COORDINATION
Put “Pratiksha | Coordinator” in the center. Draw case memory feeding Pratiksha. To her left put “Agent console” (goals, reporting lines, instructions, permissions, Shadow/Live). To her right put “Model gateway” (per-agent model selection, server-side keys, budget, latency). Label Pratiksha’s loop “Plan → delegate → observe → verify or escalate”.

3. SPECIALISTS
Draw four peer nodes under Pratiksha: “PPM | schedules and findings”, “Vendor | coverage and visits”, “Procurement | quotes, approval and PO”, “Operations | tickets and site verification”. The reporting hierarchy is separate from conditional case handoffs. Put the following illustrative branch in a separate sidebar to keep the primary drawing clear: “Sensor fault → Check contract coverage → Covered: vendor repair / Excluded: purchase approval and PO → Site test → Verified closure.” Note that a delivered part alone does not close the site issue.

4. POLICY → TOOLS → VERIFIED OUTCOME
Route specialist action proposals through a policy gate. Show “Shadow: record proposal” and “Live: check permissions and required human approval”. Only the authorized Live branch may dispatch a business write. Tools: FMS, Zoho, notifications via API or MCP. Verifier: receipt, evidence, next owner, due date. Draw one clearly labeled feedback arrow from verified outcome back to case memory.

Add a footer for identity and site scope, trace and audit, cost and latency, replay and evaluation. If space permits, put “Research options: MeMo for stable knowledge; HyperHarness for personalized retrieval” in a small dotted annotation. ECHO belongs to a separately scoped HR workspace and must not appear as the operations coordinator. Prioritize legible labels over decorative UI. Use no invented metrics or vendor logos.
```
