# 2. MCP (Model Context Protocol)

[Archive index](README.md)

One standard connection to tools, apps and data.

An open protocol that standardises how AI applications connect to external tools, applications and databases.

**Analogy**

USB-C for AI: one port, many devices.

**Where it appears**

the band under the action layer that leads to external tools such as APIs, databases, GitHub and email. Built-in tools, such as code execution and files, sit beside it and do not use MCP.

![MCP architecture diagram: an AI host with a model, host policy and three MCP clients connects through an MCP gateway to four servers. Below, the three primitives (tools, resources, prompts) and a summary of the 2026-07-28 stateless specification.](mcp.png)

Each host runs one client per server. Servers expose tools, resources and prompts, each controlled by a different party. Third-party servers are the main supply-chain risk.

## How it works

- Three roles: the host (the AI app), a client per connection, and a server that exposes a system.
- Servers offer tools (the model calls them), resources (the app attaches them) and prompts (the user picks them).
- It turns M apps × N tools of custom integrations into M + N.
- The current specification, 2026-07-28, is stateless: no sessions or handshake, so servers run behind ordinary load balancers.

## Design points

- Design tools around user intents, not raw API endpoints; fewer, sharper tools work better.
- Authenticate per user with scoped tokens, so the agent never has more access than the person.
- Keep read and write tools on separate servers.
- MCP is how an agent uses a tool; A2A is how an agent hands a task to another agent. Both now sit under the Linux Foundation's Agentic AI Foundation.

## How it fails

- Indirect prompt injection: tool results carry instructions the model follows.
- Tool poisoning and silent changes to a server's tool definitions after approval.
- The lethal trifecta: private data, untrusted content and an outbound channel in one agent.
- Tool overload: too many definitions crowd the context and hurt tool selection.

## What to measure

- Tool-selection and argument accuracy.
- Error rate and latency per tool.
- Tokens spent on tool definitions per request.

## What to do now

- Inventory systems, data classes and read or write needs.
- Build new servers against the stateless specification.
- Keep an approved server catalogue; pin and hash third-party definitions.
- Route remote MCP traffic through a gateway and trace every call.

## Interactive diagram details

### MCP gateway

Authenticates the agent and the user, enforces an allow-list of servers and tools, logs every call and applies rate limits. The 2026 specification requires Mcp-Method and Mcp-Name headers so a gateway can route and meter traffic without parsing message bodies.

**How it works in practice**

- Sits between agents and MCP servers and applies one identity, one policy and one log to all tool traffic.
- Checks each call against an approved catalogue of servers and tools, and can require approval for specific tools.
- Records arguments and results for audit, with redaction.
- The stateless 2026 specification lets any request reach any server instance, so a plain load balancer can sit in front.

**Watch out for**

- It can become a single point of failure for every tool an agent uses.
- Logging full tool results can copy sensitive data into the gateway's own store.

**Example**

Three assistants share the same governed connectors; adding a fourth needs no new integration work, and auditors read one log.

### Model

Decides which tool to call. Because tools are model-controlled, their descriptions must be written for a model: when to use the tool, when not to, and an example.

**How it works in practice**

- The model sees each tool's name, description and input schema, and picks one by emitting a tool call.
- Native function calling and MCP work together: the model still emits a function call, and MCP standardises where that function lives and how it is described.
- Tool-selection accuracy falls as the number of visible tools grows, so expose only what the task needs.

**Watch out for**

- A vague description is the most common cause of the wrong tool being chosen.
- The model reads tool results as text and can be manipulated by instructions hidden in them.

**Example**

A description that says 'Use when the user asks about maintenance, servicing or breakdowns for a specific registration number' is selected far more reliably than 'gets data'.

### Host policy

The host application owns the trust decisions: which servers are allowed, what needs the user's consent and which calls need approval. The protocol does not make these decisions for you.

**How it works in practice**

- The host decides which servers may connect, usually from an approved catalogue with owners and data classifications.
- It shows the user which server a tool belongs to, and asks for consent or approval where needed.
- It keeps the three kinds of capability separate: tools chosen by the model, resources attached by the app, prompts picked by the user.

**Watch out for**

- Many implementations blur that separation, which weakens a real security feature.
- Connecting a mail server, a file server and a web fetcher to one agent quietly assembles the lethal trifecta.

**Example**

A read-only analysis agent is never shown the server that holds write tools, so it cannot call them even if tricked.

### MCP clients

One client per server connection, inside the host. Messages are JSON-RPC, carried over stdio for local servers or Streamable HTTP for remote ones.

**How it works in practice**

- Each client holds one connection to one server and speaks the protocol on the host's behalf.
- Local servers are launched as subprocesses and reached over stdio; remote servers are reached over Streamable HTTP.
- Under the 2026 specification each request carries its protocol version, client identity and capabilities, so no session needs to be kept.
- The older HTTP+SSE transport is deprecated.

**Watch out for**

- A server written for the earlier session model that keeps state in memory will break behind a load balancer.
- Each remote call adds network latency; a 30-step loop at 300 ms per call adds 9 seconds.

**Example**

An IDE assistant runs a local file-system server over stdio, and reaches the company's shared database server over HTTP through the gateway.

### GitHub server (example)

A server exposing task-shaped tools. It uses a per-user OAuth token, so the agent acts with that person's permissions and not a shared service account.

**How it works in practice**

- Exposes a small number of intent-level tools, such as creating an issue or searching code, instead of the whole REST API.
- Authenticates per user with OAuth and audience-bound tokens.
- Returns concise, structured results with a way to fetch more.

**Watch out for**

- Wrapping twenty raw endpoints as twenty tools produces overlap that confuses the model.
- A shared service account gives the agent more access than the person it is acting for.

**Example**

A developer's agent can open an issue in repositories that developer can already access, and nowhere else.

### Fleet database server (example)

An internal server that is read-only by default and offers a resource describing the schema. Design tools around intents such as finding overdue vehicles, not around raw endpoints.

**How it works in practice**

- Owned by the domain team, which exposes five to ten task-shaped read tools plus resources describing schemas and definitions.
- Passes the user's identity to the data platform, so row- and column-level permissions are enforced where they already live.
- Paginates and summarises on the server side so results fit the context.
- Write actions live on a separate server that requires approval.

**Watch out for**

- Servers that return whole tables exhaust the context.
- Reimplementing access rules inside the server creates a second, weaker copy of them.

**Example**

find_overdue_vehicles(region) replaces three separate calls to list vehicles, fetch service records and filter them.

### Docs server (example)

A server that mostly offers resources, such as policies and procedures, and prompts, such as a summarise template.

**How it works in practice**

- Resources are attached by the application, for example the relevant policy for the question at hand.
- Prompts are named, reusable workflows that a user picks from a menu.
- Read and list responses can carry cache hints so clients do not re-fetch unchanged documents.

**Watch out for**

- Documents are untrusted content if anyone outside the team can edit them.
- Large documents should be retrieved in relevant passages, not attached whole.

**Example**

A user picks the 'summarise' prompt; the application attaches the current procurement policy as a resource.

### Third-party server

The supply-chain risk. A tool description can hide instructions, and definitions can change after approval. Allow only catalogued servers, pin and hash their definitions, and alert on any change.

**How it works in practice**

- Vet the publisher and read every tool description before approval.
- Pin the server version and store a hash of its tool definitions; compare on every connection.
- Run local third-party servers in a sandbox, or prefer remote servers you control.
- Give it only scoped, per-user credentials.

**Watch out for**

- Tool poisoning: hidden instructions inside a tool's description.
- Rug pull: definitions that change after approval. Tool shadowing: one server's tool impersonating another's.

**Example**

An alert fires because a community server's tool description changed overnight; the connection is blocked until someone reviews the difference.

### Tools

Functions the model may call, possibly with side effects. The closest web analogue is POST, PUT or DELETE.

**How it works in practice**

- Each tool has a name, a description and a JSON Schema for its inputs, optionally with an output schema.
- The model decides when to call it; the server executes it and returns a result.
- Version tools like APIs: a breaking change gets a new name.

**Watch out for**

- Tools can change data, so write tools need approval rules.
- Stack traces returned as errors make agents loop; return actionable messages.

**Example**

get_vehicle_service_history takes a registration number and an optional start date, and returns service events newest first.

### Resources

Read-only context that the application decides to attach, such as files, records and schemas. The closest web analogue is GET.

**How it works in practice**

- Identified by a URI, such as fleet://schema, and fetched by the host when it chooses.
- Used for context the model should read but never needs to 'call': schemas, definitions, reference documents.
- Responses can carry time-to-live and scope hints for caching.

**Watch out for**

- Attaching too many resources bloats the context and the bill.
- A resource is still data from a server; treat it as untrusted if the source is.

**Example**

The application attaches the column definitions for the fleet tables whenever a data question is asked.

### Prompts

Reusable templates and workflows that a user chooses to invoke.

**How it works in practice**

- A server publishes named templates with parameters; the host shows them as commands or menu items.
- The user chooses one, fills in the parameters, and the template becomes the start of the conversation.
- They package a team's known-good way of asking for something.

**Watch out for**

- A prompt from an unvetted server is an instruction written by someone else.
- Templates go stale as tools and policies change; review them like code.

**Example**

A 'monthly fleet report' prompt asks for the region and month, then runs the same steps every time.

### Current specification: 2026-07-28

This revision removed sessions and the initialize handshake, so any request can reach any server instance. It added server discovery, multi round-trip requests, cache hints with a fixed tool-list order, and an extensions framework that now holds tasks and MCP Apps. Roots, sampling and logging are deprecated with at least twelve months' notice.

**How it works in practice**

- Stateless core: each request carries its own version, identity and capabilities, and servers that need state return an explicit handle the model passes back.
- Multi round-trip requests: a server that needs input returns 'input required' and the client retries with the answers, so no stream has to be held open.
- Authorisation hardening: clients validate the issuer, credentials are bound to the issuer that minted them, and Dynamic Client Registration is deprecated in favour of Client ID Metadata Documents.
- SDKs for TypeScript, Python, Go and C# supported the new specification at release.

**Watch out for**

- It is a break with earlier versions; mixed-version fleets will exist for some time.
- The authorisation changes close protocol gaps but do not solve prompt injection.

**Example**

A long-running query returns a handle on the first call; the model passes the handle back to fetch results, and any server instance can answer.

