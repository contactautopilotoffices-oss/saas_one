# Six architectural patterns for production AI agents

Learning notes from the supplied infographic and accompanying explanation. The examples below illustrate the patterns. See the [Pratiksha console architecture](pratiksha-console-architecture.md) for the proposed SS Plaza implementation and rollout.

![Six architectural patterns for production AI agents, covering management, execution, model choice, orchestration, isolation, and memory](six-agent-patterns.png)

## 1. Separate management from model capabilities

The model interprets a request. The application manages identity, permissions, data access, and the tools available to the model.

**Example:** Claude can interpret an HR question about candidates while the backend decides which candidate records that person can see. Switching the HR agent to Gemini should preserve those access decisions.

**Design lesson:** Keep model selection editable and enforce authority in the backend.

## 2. Decouple the brain from the hands that execute

The agent proposes an action. A separate executor validates the proposal, carries it out, and returns the result.

**Example:** For “Find candidates with three years of Python experience and invite them to interview,” the model identifies the search criteria. An authorized tool queries Supabase. A messaging tool sends invitations to the approved recipients and reports which sends succeeded.

**Design lesson:** The same reasoning can run in Shadow while the executor records what would happen. An invitation counts as sent only after the messaging tool confirms it.

## 3. Pair heavy models with lightweight ones

Choose the least expensive approach that meets the task's quality target. Fixed rules can handle straightforward fields. Smaller models can classify documents, while stronger models can compare ambiguous evidence.

**Example:** A recruiting team might use a smaller model to extract experience and categorize resumes, and a stronger model such as Claude Sonnet to help a reviewer compare a shortlist. Test both on representative records and measure mistakes, latency, and cost.

**Design lesson:** Pick a model for a demonstrated need. A provider name alone tells you little about suitability for a specific job.

## 4. Route subtasks with adaptive orchestration

A coordinator chooses the next specialist using the request, the evidence already collected, and the result of the previous step.

**Example:** For a report on pending property complaints, the FMS agent fetches tickets and Analytics groups recurring issues. HR is consulted only when an unresolved assignment needs an authorized directory lookup. Reporting assembles the findings and labels any missing information.

**Design lesson:** Give each handoff a reason and an expected result. Retry transient failures within a limit. An optional step can be skipped with an explanation. A required approval stays pending.

## 5. Run tools in disposable sandboxes

For work that executes generated code or needs substantial resources, isolate the task from the main application. Limit its inputs, permissions, runtime, and outputs.

**Example:** To analyze 3,000 candidate records with a generated Python script, supply only the approved fields to a temporary worker. Run the analysis, validate the result, return the permitted output, and discard the worker and temporary files.

**Design lesson:** Isolation limits the effect of a faulty task. Access checks still apply before data enters the worker.

## 6. Consolidate memory between sessions

After a run, condense useful observations into durable records. Keep their source, scope, and review status so the next run can retrieve relevant knowledge and correct outdated conclusions.

**Example:** An HR agent reviews 100 candidate profiles and observes a pattern in the Python experience described by one group. It can retain a scoped, evidenced observation for a future search. A reviewer can check the original sample before relying on it. The observation cannot establish the skills of an individual candidate.

**Design lesson:** Retain what the next task needs, with evidence. Consolidation can run in the background. One-off instructions and unverified observations should stay distinguishable from approved long-term knowledge.

## How they work together

For “Find candidates and prepare a recruitment report,” the coordinator routes candidate search to HR and aggregate analysis to Analytics (4). The backend checks who may access the data (1). The models propose searches and summaries, and tools execute the permitted steps (2). Choose model capacity for each task (3). Run any generated analysis code in a temporary worker (5). Save the report's sources and approved reusable findings for future work (6).

Three ideas carry over to Autopilot: **decouple** reasoning from execution, **orchestrate** specialists around a shared case, and **remember** useful facts with their sources.
