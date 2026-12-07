# MeMo and RAG: a worked example for Autopilot

Supplied learning notes. The people, property, and vendors below form an illustrative scenario.

Let's forget the technical terminology for a moment. I'll explain **MeMo: Memory as a Model** using a real-world example, then show you exactly what happens inside the system.

The biggest thing you need to understand is this:

**Traditional RAG stores your knowledge in a database and searches it when you ask a question. MeMo trains a separate AI model to learn that knowledge and answer questions about it.**

Think of the difference between:

- RAG: A person who has access to a huge library and searches for the right books whenever you ask something.
- MeMo: A person who has studied that library and developed an internal understanding of its contents.

Both can answer questions. But the way they obtain knowledge is different.

## **1. Let's use a company example**

Imagine Autopilot has these three documents:

**Document 1 — HR records**

Employee Rahul works in the Facilities Department.

**Document 2 — Property records**

The Facilities Department manages Jindalx Tower in Noida.

**Document 3 — Maintenance reports**

Jindalx Tower has experienced repeated AC failures. Vendor CoolTech handles its AC maintenance.

Now imagine someone asks:

**"Which vendor is responsible for recurring AC problems at the property managed by Rahul's department?"**

This is a difficult question because the answer is spread across three documents.

Let's see how RAG and MeMo handle it.

## **2. How traditional RAG handles this**

## **Traditional RAG**

1. **User asks a question**

   Which vendor handles recurring AC problems?
2. **Search the document database**

   Search for relevant chunks from all three documents.
3. **Retrieve matching information**
   - Rahul → Facilities
   - Facilities → Jindalx Tower
   - Jindalx Tower → CoolTech
4. **Send retrieved chunks to Claude**

   Claude receives the chunks as context.
5. **Claude connects the information**

   It reasons that CoolTech is the vendor.

Answer: CoolTech

The challenge: RAG must find the right information every time you ask a question. If retrieval misses an important document, the answer can be wrong.

## **3. Now, how MeMo handles the same documents**

This is where things get interesting.

MeMo has two major phases:

- **Phase A: Training the memory** — before anyone asks questions.
- **Phase B: Using the memory** — when someone asks questions.

### **Phase A — Building the Memory Model**

**Step 1. Feed all three documents into a Generator Model.**

The Generator Model is an LLM that processes your documents.

It doesn't simply copy and save them. It converts their information into something the paper calls *Reflections*.

**Step 2. Generate five types of knowledge.**

The paper uses five stages to create its training dataset:

1. **Fact Extraction**

   Extract individual facts from documents.

   Example: Rahul works in Facilities. CoolTech handles AC maintenance.
2. **Consolidation**

   Combine related or overlapping facts into richer questions and answers.

   Example: Which department manages Jindalx Tower?
3. **Verification and Rewriting**

   Check whether the generated questions and answers are correct, clear and understandable without missing context.

   Example: Rewrite "Who manages it?" as "Which department manages Jindalx Tower?"
4. **Entity Surfacing**

   Teach the dataset to identify entities from their descriptions and relationships.

   Example: Which property is managed by the Facilities Department?
5. **Cross-Document Synthesis**

   Connect information across different documents.

   Example: Which vendor handles AC maintenance at the property managed by Rahul's department?

**Step 3. Train a separate Memory Model.**

Now the generated question-answer pairs are used to fine-tune a dedicated AI model.

For example, the training dataset contains relationships like:

| Question                                                              | Answer        |
| --------------------------------------------------------------------- | ------------- |
| Who works in Facilities?                                              | Rahul         |
| Which property does Facilities manage?                                | Jindalx Tower |
| Who handles its AC maintenance?                                       | CoolTech      |
| Which vendor handles AC maintenance at Rahul's department's property? | CoolTech      |

The Memory Model learns these relationships in its own model parameters (weights).

**Here's the crucial part:**

The Memory Model is trained on the generated question-answer dataset, not by searching the original documents at query time.

It effectively becomes a compact, specialized knowledge model for your company.

### **Phase B — Asking the Memory Model questions**

Now imagine the Memory Model has already been trained.

A user asks Claude:

"Which vendor is responsible for recurring AC problems at the property managed by Rahul's department?"

MeMo uses a three-stage questioning process.

## **The three-stage inference process**

Stage 1

**Grounding — Understand the clues**

Claude breaks the complex question into simpler questions and asks the Memory Model:

- Which department does Rahul work in?
- Which property does that department manage?

**Memory Model responds**

- Facilities Department
- Jindalx Tower

Stage 2

**Entity Identification — Narrow down the target**

Claude now knows the target property is Jindalx Tower.

It asks the Memory Model targeted follow-up questions to identify the relevant vendor and maintenance issue.

**Memory Model responds**

- Jindalx Tower has recurring AC failures.
- CoolTech handles AC maintenance.

Stage 3

**Answer Synthesis — Put everything together**

Claude combines the information it received from the Memory Model.

**Final answer**

CoolTech is responsible for AC maintenance at Jindalx Tower, the property managed by Rahul's department.

This is the actual three-stage interaction described in the research paper.

## **4. So where is the actual memory stored?**

This is probably the most important part to understand.

In traditional RAG:

**Your documents remain in a database.**

The system searches them and retrieves relevant information whenever needed.

In MeMo:

**Knowledge is encoded into the Memory Model's weights.**

The model has been fine-tuned to answer questions about that knowledge without accessing the original documents at inference time.

Think of it like studying for an examination:

- RAG = Open-book examination. You search your books for every answer.
- MeMo = Closed-book examination. You studied the material beforehand and answer from what you learned.

One important distinction: MeMo doesn't magically store every original document perfectly. It learns from the generated training examples, so mistakes or missing relationships during preparation can become weaknesses in its memory.

## **5. What happens when company data changes?**

Suppose CoolTech is replaced by another vendor, ServicePro.

With RAG, you can update the maintenance document and your retrieval system can use the updated information.

With MeMo, you need a process to incorporate the new information into the Memory Model, potentially regenerating the reflection dataset and fine-tuning an updated model.

This is one of the major trade-offs.

## **6. My recommendation for Autopilot**

I would not replace your entire RAG architecture with MeMo.

I'd consider this architecture:

**Autopilot Orchestrator**

Understands user intent and routes queries

**RAG**

Live documents, policies, tickets and frequently changing data

**MeMo**

Stable knowledge and complex cross-document relationships

**Executive LLM (Claude / Gemini)**

Combines knowledge and performs reasoning

**Final Answer / Action**

**Three things I want you to remember:**

1. Generator Model converts documents into a carefully constructed question-answer training dataset.
2. Memory Model learns that knowledge through fine-tuning.
3. Executive Model asks the Memory Model targeted questions and combines its answers.

That's MeMo in a nutshell.

**One final distinction:** MeMo is not a conventional agent memory system that remembers every conversation. It is primarily a way to turn a large knowledge corpus into a separately trained, queryable model.

You can explore the [original research paper](https://arxiv.org/abs/2605.15156) and its [implementation on GitHub](https://github.com/arunv3rma/MeMo).
