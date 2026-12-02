# MeMo: Memory as a Model

Ryan Wei Heng Quek and colleagues, May 2026. Reading note based on the supplied abstract. [Paper on arXiv](https://arxiv.org/abs/2605.15156)

![Supplied first-page excerpt showing the title, authors, and abstract of MeMo](memo-abstract.png)

## The idea

For a step-by-step comparison with document retrieval, see the [worked example about finding a site's AC maintenance vendor](memo-worked-example.md).

MeMo trains a separate memory model on new material while leaving the model that answers questions unchanged. The authors report that it can capture relationships across documents and works with proprietary models because it does not require access to their internal weights or output scores. They evaluate it on BrowseComp-Plus, NarrativeQA, and MuSiQue. Their claim about cost concerns retrieval at inference time: it does not establish what it costs to train or refresh the memory. [Authors’ abstract](https://arxiv.org/abs/2605.15156)

## A question for the SS Plaza pilot

Could learned memory help Pratiksha recognize recurring procurement delays when the evidence is spread over several cases? Compare it with direct retrieval on the same historical questions. Ask a site lead to score each answer for accuracy, source evidence, and whether it changes correctly after a record is corrected. Measure the cost of keeping the memory current as well as answering the question.

For a question such as “Has this invoice been approved?”, use the authorized approval record. A learned association can suggest where to look, but only the record establishes who approved the invoice and when. MeMo remains a research option for the [console plan](pratiksha-console-architecture.md).
