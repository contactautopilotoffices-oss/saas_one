# Email ingestion and memory by module

The first diagram follows an illustrative batch of 50,000 Zoho emails. That figure describes the example. For the SS Plaza pilot, the same steps can be applied to a single authorized purchase thread and its attachments.

![Eight stages of email ingestion, from Zoho extraction through validation and distribution](email-ingestion-pipeline.png)

| Stage | What happens to a message |
|---|---|
| 1. Extract | Read the message and retain its mailbox, thread, and message references. |
| 2. Clean | Strip formatting, signatures, and repeated quoted text from the working copy. Preserve the original source. |
| 3. Classify | Identify its topic and relevance, such as maintenance, HR, finance, or marketing. |
| 4. Process attachments | Extract tables, names, and amounts from relevant PDFs, spreadsheets, and documents. Keep the attachment and page or row reference. |
| 5. Extract facts | Record the property, vendor, issue, and date. Mark missing details as unknown. |
| 6. Resolve entities | Check whether spelling variants refer to the same property or supplier before merging records. |
| 7. Validate and deduplicate | Reconcile facts against dated evidence. A newer email asking for payment can coexist with an older approval and does not prove that Finance released the funds. |
| 8. Distribute | Send searchable evidence to retrieval, verified case changes to the database, and authorized follow-up to the task manager. Stable relationships are candidates for memory experiments. |

## Where retrieval and learned memory could help

The second diagram proposes this division of work. RAG retrieves source material when a question arrives. MeMo learns relationships from a prepared corpus and needs a refresh process when those relationships change.

| Autopilot module | RAG sources | Possible MeMo use |
|---|---|---|
| HR | Policies and candidate records | Historical hiring knowledge |
| FMS | Tickets and reports | Recurring operational patterns |
| Procurement | Quotes and invoices | Historical vendor relationships |
| Finance | Bills and financial documents | Relationships across past financial records |
| Meetings | Transcripts and decisions | Stable knowledge across meetings |
| Company intelligence | Searchable documents | Relationships across documents |

![Reference table comparing proposed RAG and MeMo uses across six Autopilot modules](rag-memo-by-module.png)

In the diagram's fictional example, a question about Rahul's department leads to Jindalx Tower and then to CoolTech. Learned memory could suggest that connection. To answer who holds the contract today, retrieve the dated maintenance record and show its source. See the [worked example](memo-worked-example.md).
