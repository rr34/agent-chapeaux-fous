# Agent Slayer Terminology

The number is part of each canonical name. A retained term may describe an
excluded, legacy, or future option; its presence here does not claim that the
corresponding feature is callable.

**1. Agent Slayer application** — The standalone Node.js application that
receives requests, constructs context, registers and executes tools, calls the
model transport, records activity, and returns the final response.

**2. OpenAI language model used by the agent** (LLM) — The OpenAI model selected
by `SLAYER_MODEL` and reached through the configured provider-neutral transport.
One LLM call is one round trip to this model. Tool calls are counted separately;
one LLM response can request several tools, and sending their results back to
the model is another LLM call.

**3. TLOM MCP server** — TLOM's user-scoped Streamable HTTP MCP endpoint at
`https://mytlom.com/api/mcp`, from which Agent Slayer discovers property,
building, item, manual, and property-task tools.

**4. TLOM API** — TLOM's backend, including the implementation beneath **3.
TLOM MCP server**. It is owned by the TLOM product, not this repository.

**5. Legacy phone-app transcription** — The earlier proposal to use a separate
phone client's transcription path. It is absent from the current system.

**6. Phone-native transcription** — Speech-to-text completed by the phone or
keyboard before text reaches Agent Slayer. It does not preserve original audio
and is not the selected recorded-request path.

**7. Agent-server transcription service** — The local faster-whisper worker
that converts a stored recording into text before the model request.

**8. Direct audio input to the OpenAI model** — Sending original audio to an
audio-capable OpenAI model. It is explicitly excluded from the current design.

**9. Agent Slayer HTTP service** — The loopback Node HTTP server that provides
static files, health, request, voice, trace, and optional MCP OAuth endpoints.

**10. Agent Slayer web client** — The mobile-friendly browser client for typed
input, image/file attachment, recording, request status, API usage/cost,
integration state, and request traces. Its target phone layout puts a large red
voice button first and shows elapsed time plus the current operation for every
active request.

**11. Agent Slayer request queue** — The application-owned strict FIFO worker
shared by typed and recorded requests.

**12. ChatGPT subscription** — A historical concept from the removed
subscription-backed model path. It is separate from **14. OpenAI Platform API
account** billing and is not used by this application.

**13. ChatGPT subscription connection** *(formerly ChatGPT OAuth connection)* —
A historical concept from the removed subscription-backed model path. No such
connection is configured or callable.

**14. OpenAI Platform API account** — The selected separately metered developer
service authenticated with the server-side `OPENAI_API_KEY`. Token usage and
editable cost estimates are visible on the AI Usage screen.

**15. Phone audio recorder** — The browser `MediaRecorder` path that captures an
original microphone recording for upload.

**16. Audio transport** — The authenticated HTTP upload from **10. Agent Slayer
web client** to **48. Voice-ingestion service**. TLS or private-network
publication is supplied by deployment infrastructure.

**17. Agent speech-generation service** — The OpenAI Platform speech service
used server-side for disclosed AI narration in video productions and temporary
mobile concert introductions. Ordinary live Agent responses still use
browser-native speech synthesis in the web client.

**18. Phone audio player** — The current web client automatically speaks each
completed response submitted by that browser unless Respond silently was
selected. The preference and pending response IDs survive reloads in browser
storage. Stopping or interrupting playback is not yet implemented.

**19. Agent activity ledger** — The append-only chronological record of
observable request, context, model, tool, response, error, usage, and media
events stored in `activity_events`.

**20. Agent media storage** — The configured filesystem root for original voice
recordings and any future request artifacts, with metadata stored in `files`.

**21. Agent short-term memory service** — The bounded recent-history query used
when constructing context for one request. It is not a separate database.

**22. Agent long-term memory** — Explicit text search over older requests and
responses in the same chronological ledger.

**23. Agent observability system** — Health and per-request trace views derived
from runtime state and **19. Agent activity ledger**, including the compact live
elapsed-time and current-stage display.

**24. Time v3 MCP server** — A possible controlled Time v3 tool boundary. It is
retained in the vocabulary but is not currently configured.

**25. Video-production service** — The native domain that packages explicitly
selected completed interactions into a versioned portable script and, when
requested, atomically queues its linked background MP4 job.

**26. Built-in video-render worker** — The single-concurrency background
service that prepares original request audio or disclosed AI narration, then
renders the script's designed Agent-interface reproduction through Remotion.

**27. Portable video-script contract** — The versioned production brief,
generator prompt, grounded scene plan, optional built-in render scene types,
continuity requirements, and negative constraints stored for one script.

**28. Selected-interaction production context** — The bounded, chronologically
ordered, source-referenced request and response evidence prepared only after
orientation selects the advertised video context view.

**29. Content-selection process** — A deferred automated process for choosing
interactions to turn into content.

**30. Content approval queue** — A deferred interface for reviewing, editing,
approving, rejecting, or scheduling generated content.

**31. Social publishing integration** — Deferred connections that would publish
content to external social platforms and record the result.

**32. Telephone provider** — A deferred SIP, Twilio, or similar call transport.

**33. Telephone-answering agent path** — A deferred call-specific workflow
joining a telephone provider, voice handling, Agent Slayer, tools, history, and
speech generation.

**34. TLOM database** — TLOM's private application data store. TLOM owns its
schema, user isolation, authorization, and internal instrumentation.

**35. Agent database** — The MariaDB database containing Agent Slayer's ledger,
history, files, durable profile facts, personal to-dos, journal entries, and any
compatible domain tables and views.

**36. Publishable-content filter** — The initial video-script boundary that
bounds selected request and response text, redacts recognized secret patterns,
and deterministically removes UI machine-reference lines, legacy identity JSON,
UUIDs, and unmistakably opaque long identifiers from only the video projection.
The stored Agent request, response, and functional reference context remain
unchanged. Broader policy classification remains future work.

**37. Personal communications server** — A deferred authoritative self-hosted
email, calendar, and contacts service.

**38. Independent audit writer** — A deferred separate writer that could make
the activity ledger more resistant to mutation by ordinary application actions.

**39. Agent communications interface** — A deferred controlled interface for
email, calendar, contacts, and related communications.

**40. Public email network** — External mail servers and SMTP delivery outside
a future personal communications server.

**41. Legacy upstream project** — The public project used by the earlier
architecture. It is not a dependency of the current Agent Slayer application.

**42. Upstream contribution workflow** — The retained process for researching
and proposing an issue, test, documentation correction, or patch to an upstream
dependency when explicitly authorized.

**43. GitHub contribution identity** — The user's GitHub account, credentials,
authorship, and permissions used for an authorized public contribution.

**44. Contribution audit trail** — Ledger events connecting an observed issue
to research, a proposal, authorized public activity, feedback, and outcome.

**45. Adobe Premiere bridge** — A deferred desktop integration that could turn
structured video jobs into Premiere projects and exports.

**46. Android voice-client candidate** — A retained category for evaluating a
replaceable native Android voice client. No candidate is part of this runtime.

**47. Private voice web client** *(formerly Tailnet voice web client)* — The
recording-capable portion of **10. Agent Slayer web client**. It can be published
privately through deployment infrastructure but is not coupled to Tailscale. Its
primary control is the large red recording button at the top of the phone
interface.

**48. Voice-ingestion service** — The `/api/voice` path that authenticates and
stores original audio, registers the file, creates a request, and wakes the FIFO
worker.

**49. Schema semantic compiler** — The retired integration with a separately
maintained schema-explanation library. Agent Slayer no longer depends on it.
MariaDB comments document storage; owning tool contracts explain inputs/results.

**50. Agent request** — One user input and all processing until exactly one final
user-visible response or error. Internally it is correlated by a request UUID
stored as `turn_id`; “turn” remains a transport or schema mechanic, not the
preferred user-facing term.

**51. Slayer runtime** *(formerly Slayer runtime plugin)* — The application code
that builds the exact model request, records its context and tools, runs the
provider-neutral transport, dispatches requested tools through the registry,
returns each result to the same model exchange, and accepts the final response.
It is not a plugin.

**52. MCP artifact transfer** — The provider-opted-in application function that
verifies one persisted Agent Slayer file and relays its bytes through a remote
MCP's advertised same-origin, bearer-authenticated HTTP artifact endpoint. MCP
tool calls remain the compact control plane; raw resumable HTTP is the bulk data
plane. The provider owns upload state and the opaque resulting artifact.
Transfer proves byte receipt only; it does not infer provider workflow meaning
or prove that a later domain import was validated or committed. The adapter
classifies failures against the advertised contract and blocks unchanged
terminal contract mismatches until successful integration rediscovery.

**53. Chapeaux Fous self-knowledge service** — The native read-only capability
that returns source-referenced facts about Chapeaux Fous's identity and name,
interaction and hats system, request and voice path, deployment boundaries,
current runtime, connected integrations, and live callable-tool inventory. Its
hats facts come from the same versioned catalog as the web manual and derive
current availability from the live registry. It provides operational
self-knowledge, not a claim of human consciousness. Its Tailscale description
documents private publication infrastructure while preserving that the
application itself can observe a request channel but cannot prove which network
proxy carried an individual request.

**54. First-class object binding** — The compact, bulk-shaped connection from
user language to one or more verified domain objects. It preserves each
object's contextual use role, domain-qualified type, owning source,
provider-native primary ID, stable reference, human-facing display name, and
source event numbers together. The role distinguishes non-interchangeable uses
of same-type objects without becoming part of their identity.
The ID and reference provide machine identity; the display name provides human
identity. A binding makes the target exact but does not authorize an operation
or replace the owning domain's freshness and business validation. Its normative
runtime shape is
`config/protocol-schemas/first-class-object-binding.v1.schema.json`, produced
from Object Description metadata and consumed through object-input binding
metadata.

**55. Native capability package** — One self-contained filesystem unit at
`config/capabilities/<capability-id>/` containing a schema-valid
`capability.json` and its single declared `guidance.md`. The manifest owns the
family's stable identity, routing summary, aliases, coordination-guidance
reference, attachment hints, read-only expectations, and explicit
cross-capability dependencies. For native data capabilities it also owns the
complete resource lifecycle matrix. Guidance coordinates tools but cannot
redefine them. Resource declarations compile repetitive native Tool Description
routing facts; each tool's exact schemas, execution semantics, annotations, and
implementation remain owned by its registration module. The shared versioned schemas and
validators are the structural source of truth; the daily-paper package is a
reference example, not a base tool whose semantics other tools inherit. Native
object producers, unbound identifying reads, and role-specific object inputs
are also declared by the owning registration module against the shared object
ontology rather than inferred from a central tool-name map.

**56. Common-sense core** — The compact structured result of the first model
interaction for an Agent request. It records the ordinary-language end state,
batch-shaped actions with application-assigned stable request-local identities,
compact first-class outcome objects with application-assigned identities and
request-grounded or inferred cardinality, supplied
stable target and set references, request-local
object and directed relationship sets, unresolved target slots, relevant user
constraints, genuine blocking questions, bounded context requests, selected
capability families, confirmed prepared-change references, and literal temporal
resolutions. Outcome objects preserve continuity into execution and completion;
they describe intended first-class final-state roles rather than rows, calls, or
tool order. It does not select exact tools, copy full object bindings, generate
audit policy, or restate generic safety prose. Orientation emits an instruction,
targets, and scope per action. Application code normalizes these into the
accepted core, verifies current selections, and hydrates exact bindings. A
separate schema-free interaction selects the initial exact tool names.
Execution then receives the core, the
selection brief, and exact schemas only for those selected tools.

**57. Object reference set** — A named immutable membership snapshot whose
members are exact stable references to first-class objects. Selecting it selects
every listed member. The structure may present a compact candidate set for one
already grouped binding, but being returned together does not make that set a
current target; orientation must select it explicitly.

**58. Relationship reference set** — A named immutable snapshot of one typed,
directed relationship containing exact `fromRef` → `toRef` edges. The edge pairs
are first-class context and must survive orientation, pruning, execution, and
later reference without becoming two unrelated endpoint lists.

**59. Printable-report service** — The native document function that validates
one bounded, versioned model of table, list, or checklist sections; renders it
through application-owned print templates; verifies and durably registers the
resulting PDF; and returns a typed receipt plus first-class file binding. It
formats already gathered content and verifies any supplied source references
against the current exact object bindings. It does not query source domains,
accept arbitrary HTML or remote assets, or replace purpose-built document
workflows such as Daily Paper and Payments invoices.

**60. Object relationship-edge view** — The read-only indexed MariaDB consumer
surface `object_relationship_edges`. Its transactionally maintained derived
table stores one canonical enum-and-two-ID existence tuple for each distinct
reviewed connection between first-class native objects. The enum contract fixes
the ordered endpoint types; separate forward and reverse indexes support either
lookup direction without duplicating the relationship. The compact
`object_relationship_edges_source` computation owns rebuild and exact parity
audit. Neither surface is an authority, mutation path, recursive graph
traversal, first-class-object declaration, source-evidence replica, or
immutable relationship reference set.

**61. Physical item** — One authoritative native record of a physical
possession, or a counted set of equivalent possessions, shown in the product's
**Things** section. It owns possession-specific facts and notes while related
work, content, files, and contacts remain exact independent objects connected
through domain-owned join tables. A physical item is not a generic superclass
for every first-class object.

**62. Native resource lifecycle** — The exhaustive capability-owned operation
matrix for one first-class native object or physical native relationship. An
object declares create, read, update, and delete or archive; a relationship
declares link, read, attribute update, and unlink. Every cell either names its
owning tool and batch shape, records a reasoned intentional limitation, or
labels an unimplemented gap as visible debt. The
registry compiles ordinary native Tool Description routing facts from this
matrix, repository verification proves coverage of the object catalog and
physical join tables, and startup proves supported cells resolve to truthful
registered schemas. It is a domain contract, not a database-schema interface.

**63. Music metadata document** — The versioned JSON description attached to
one durable audio `files` record and validated by
the versioned schemas under `config/`. Version 2 describes nullable release
placement independently from the musical work and up to two ordered
subdivisions of that work. Version 1 remains readable through a deterministic
projection. Filenames and embedded ID3 tags may supply ingestion hints, but the
stored document is the player's structured authority and unknown facts remain
null. User playback choices are not music metadata.

**64. Mobile music player** — The authenticated Expo client surface that groups
durable MP3 files by their validated music metadata, displays readable release,
work, and sequence titles, and lets `+` append a release, work, or track to one
concert queue. The queue is the only playback source and visibly interleaves
temporary disclosed AI-voice introductions assembled from listener-selected
metadata. It streams music from Agent media storage and temporary narration
with range requests, stops at the queue boundary, and remains a playback
surface over the native file domain rather than a second music store.

**65. Tool-selection brief** — The compact structured result of the model
interaction after orientation and deterministic context preparation. It
contains a short nonbinding operational summary and the smallest exact initial
tool-name set chosen from validated provider-published routing metadata. It sees
no callable tool schemas and does not predict arguments, required fields,
results, or call order. Execution receives exact schemas only for that set and
may refine the approach or explicitly request another tool from the accepted
capability families as evidence develops. The interaction is omitted only when
one self-contained confirmed provider-prepared change already fixes the exact
available target tool and complete arguments and the current request contains
only a bounded confirmation phrase; that deterministic exception does not let
orientation select a tool.

**66. Outcome Evidence Binding** — A compact versioned provider-owned result
contract that maps an exact output path to a declared first-class object type,
effect, optional semantic role, and whether the returned objects count toward
the accepted outcome. The runtime evaluates it after execution and stores the
exact stable references on the receipt. It is not model-facing planning,
resource-lifecycle ownership, or inference from field names, schema shape, or
other objects returned by the same call.
