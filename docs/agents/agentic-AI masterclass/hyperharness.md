# HyperHarness: personalized agent harnesses from user histories

Reading note based on the supplied first-page excerpt by Zhaoxuan Tan and colleagues. The paper studies how an agent chooses relevant parts of a user's permitted history and uses that evidence when answering.

![Supplied HyperHarness first page, including the abstract and a comparison of per-user optimization with a shared generator](hyperharness-first-page.png)

## What gets learned

During training, task scores across users help refine a shared generator that writes retrieval and answer-guidance functions. For a new user, the frozen generator takes the permitted history and produces a personalized harness in one pass. The answering model's weights stay unchanged.

This addresses a different question from [MeMo](memo-memory-as-a-model.md). MeMo asks where knowledge can be learned. HyperHarness asks how an agent can select and use the evidence available to a particular user.

## What the authors report

The abstract describes three benchmarks and three answering models. HyperHarness ranked first on aggregate score in seven of nine settings and second in two. The authors report gains of up to 5.95 points over the strongest baselines and 90.32% fewer matched answer-time tokens relative to long-context prompting. The token comparison concerns answering a request. It does not measure the full cost of training and generating harnesses.

## A question for Autopilot

For the same open purchase case, a site lead might need the latest delivery update while a buyer needs the quote and approval history. A Shadow evaluation could compare a fixed retrieval rule with personalized evidence selection for each role. Score whether each answer cites the right record and respects the user's existing access. The application must enforce that access regardless of what the generated function requests.
