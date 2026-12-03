# 6. Evals

[Archive index](README.md)

Tests that decide whether a version ships.

Systematic, repeatable tests that measure an AI system's accuracy, safety and task completion.

**Analogy**

quality checks before a product launch.

**Where it appears**

fed by observability, and linked back to the harness: evals test it and gate every change. This is separate from the goal check, which verifies a single answer inside the loop.

![Eval lifecycle diagram: task sources feed a task set and an eval harness that runs the agent under test. Traces go to code graders, an LLM judge and human review, then to metrics and a release gate. Failures loop to fix and re-run; passes ship to production with online evals.](evals.png)

Tasks run in clean environments for several trials; graders score each trace; metrics feed a release gate. Production failures loop back as new tasks.

## How it works

- An eval gives the system a task in a clean environment and applies grading logic to what it did.
- Capability evals show what the agent can do; regression evals should pass at nearly 100%; safety evals probe for harmful actions.
- Graders: code where you can, a model-based judge where you must, people to calibrate both.
- Results gate releases, model upgrades and routing changes.

## Design points

- Start with 20 to 50 real tasks from logs, tickets and known failures.
- Write the success criteria before running anything.
- Run several trials per task; one run is not a measurement.
- Grade outcomes and safety, not one fixed path.

## How it fails

- Shipping on impressions from a few hand-tried prompts.
- Using public benchmark scores as a stand-in for your own tasks.
- A judge model that disagrees with your experts.
- Tuning to the test set until it stops predicting production.

## What to measure

- Pass rate with a confidence interval, by task category.
- pass@k (at least one of k tries succeeds) against pass^k (all k succeed). At 80% per try and k = 5, that is about 1.00 against 0.33.
- Agreement between each judge model and human graders.

## What to do now

- Build a private task set before optimising anything.
- Gate every release on it, with no category allowed to regress.
- Read the transcripts of failures and of suspicious passes.
- Turn every incident into a new task.

## Interactive diagram details

### Release gate

Thresholds that block a release, with no category allowed to regress. This is what turns measurement into a decision.

**How it works in practice**

- Any change to a prompt, model, tool or harness setting runs the eval suite before it ships.
- The gate compares the new scores against the current baseline, with thresholds agreed in advance.
- It runs in continuous integration, like unit tests.

**Watch out for**

- A gate with no agreed threshold becomes a discussion every time.
- Small task sets give noisy scores; a two-point change on 30 tasks is usually noise.

**Example**

A model upgrade raises average quality but drops the safety suite from 100% to 96%; the gate blocks it.

### Task sources

Real user tasks, incidents and complaints, expert edge cases and, later, synthetic variants. Real tasks beat synthetic ones for the first set.

**How it works in practice**

- Real failures from production traces are the most valuable source.
- Add cases written by domain experts, and edge cases written deliberately.
- Synthetic cases fill gaps but should be reviewed by a person.

**Watch out for**

- A set built only from imagined cases misses how users really behave.
- Public benchmarks may be in the model's training data.

**Example**

Every incident produces at least one new eval task, so the same failure cannot return unnoticed.

### Task set

Capability tasks start with a low pass rate and give the team a hill to climb. Regression tasks should pass at nearly 100%. Keep a safety suite and a held-out split that is not used for tuning.

**How it works in practice**

- Each task has an input, a starting environment and a definition of success.
- Start with 20 to 50 tasks drawn from real use and grow from there.
- Keep separate suites for capability (hard tasks you hope to pass) and regression (tasks you must keep passing).
- Hold some tasks back so you do not tune to the whole set.

**Watch out for**

- A suite the agent passes at 100% no longer tells you anything; add harder tasks.
- Ambiguous tasks, where two experts would disagree, produce noise, not signal.

**Example**

A fleet-query suite contains 40 questions with known answers computed independently from the database.

### Eval harness

Runs each task in a clean, reproducible environment for 3 to 10 trials, in parallel. Use batch processing to keep runs cheap enough to repeat often.

**How it works in practice**

- Sets up a clean environment for each task, runs the agent, records the trace and calls the graders.
- Runs tasks in parallel and repeats each one several times.
- Stores results so runs can be compared over time.

**Watch out for**

- State leaking between tasks, such as leftover files, makes results unreliable.
- The eval environment must match production tools and limits, or the scores mislead.

**Example**

Each task starts from a fresh database snapshot, so one run's writes cannot affect the next.

### Agent under test

The prompt, tools, model and harness, each pinned to a version, so a result can be traced to exactly what was tested.

**How it works in practice**

- The complete system is tested: model plus harness, tools, prompts and settings.
- Pin every version so a result can be reproduced.
- Test components separately as well, for example the retriever or a single tool.

**Watch out for**

- Testing the model alone says little about how the agent behaves.
- An unpinned model alias can change underneath you between runs.

**Example**

The same model scores very differently in two harnesses, which shows the harness is the thing being measured.

### Trace and outcome

Everything the agent did, plus the final state of the environment. Graders can score either or both.

**How it works in practice**

- The outcome is the final state of the world: the file written, the record updated, the answer given.
- The trace is the path taken: each model call, tool call and result.
- Grade the outcome first; use the trace to understand why.

**Watch out for**

- Grading the exact path penalises valid solutions that took a different route.
- An agent can say it succeeded when the outcome shows it did not; check the state, not the claim.

**Example**

The agent reports that the work order was created; the grader queries the database and finds no such record.

### Code graders

Tests, database checks, schemas and tool-call verification. Fast, cheap and deterministic, but only for outputs that can be checked mechanically.

**How it works in practice**

- Deterministic checks: unit tests, exact or fuzzy matches, schema validation, database-state checks.
- They are fast, cheap and repeatable.
- Use them wherever a correct answer can be specified.

**Watch out for**

- They are brittle to harmless variation, such as formatting.
- They cannot judge tone, helpfulness or reasoning quality.

**Example**

A grader checks that the returned total matches the reference figure to within one cent.

### LLM judge

A model scores open-ended output against a rubric. Use one criterion per call, ask for reasoning before the verdict, and calibrate against human labels. Watch for position, length and self-preference bias.

**How it works in practice**

- A model scores the output against a written rubric.
- Ask for one dimension at a time, with a pass or fail decision and a reason.
- Calibrate it against human labels on a sample and re-check periodically.

**Watch out for**

- Judges favour long, confident answers and can be swayed by the output itself.
- An uncalibrated judge gives a number that looks precise and means little.

**Example**

A judge asked 'does the summary contain any claim not in the source?' agrees with human reviewers on 9 of 10 sampled cases.

### Human review

Experts set the gold labels on a sample and read suspicious passes. Slow and expensive, so used to calibrate the other two.

**How it works in practice**

- Experts label a sample to set the standard that the other graders are measured against.
- They review the cases where graders disagree.
- Regularly reading raw transcripts finds problems no metric was built to catch.

**Watch out for**

- It is slow and expensive, so reserve it for calibration and high-stakes cases.
- Reviewers disagree with each other; measure that too.

**Example**

Two analysts each label 50 outputs; the 8 where they disagree are used to tighten the rubric.

### Metrics

Pass rate with a confidence interval, split by category. pass@k is the chance at least one of k tries succeeds; pass^k is the chance all k succeed. At 80% per try and k = 5 that is about 1.00 against 0.33, so choose the one that matches how users experience the product.

**How it works in practice**

- Success rate per task, plus cost, latency and steps.
- pass@k: the chance of at least one success in k attempts, which measures what the agent can do.
- pass^k: the chance that all k attempts succeed, which measures reliability.
- Report confidence intervals, not just averages.

**Watch out for**

- The two diverge quickly: at 75% per attempt, three attempts give about 98% pass@3 but only about 42% pass^3.
- A single overall score hides which task types got worse.

**Example**

A customer-facing agent is judged on pass^k, because users need it to work every time, not once in three tries.

### Fix and re-run

A failed gate sends the change back: fix the harness, tools, prompt or model choice, then run the suite again.

**How it works in practice**

- Read the failing transcripts and group failures by cause.
- Fix the most common cause, whether it is a prompt, a tool, the harness or the task itself.
- Re-run the whole suite to confirm the fix and check for regressions.

**Watch out for**

- Some failures are faults in the task or grader, not the agent; fix those first.
- Tuning repeatedly against the same set overfits to it.

**Example**

A third of failures trace to one unclear tool description; rewriting it fixes them all at once.

### Production and online evals

Sample live traces daily, score them with judges and alert on drift. Every confirmed failure becomes a new task, which keeps the suite current.

**How it works in practice**

- Sample live traffic and score it with the same graders used offline.
- Combine with user feedback, such as ratings, edits and escalations.
- Use A/B tests or shadow runs for changes that pass the offline gate.
- Feed failures back into the task set.

**Watch out for**

- Offline suites drift away from real use unless refreshed from production.
- Scoring live traffic raises privacy questions; redact and sample.

**Example**

Five per cent of production runs are scored nightly; a drop in the groundedness score triggers an alert before users complain.

