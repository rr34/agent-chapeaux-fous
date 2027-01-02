# Time v3 Agent

Time v3 Agent is a small, inspectable model-and-tools application. The internal
repository and compatibility identifiers still use `agent-slayer`. It is not an
agent framework and has no plugin host. The request compiler, tool registry,
MariaDB ledger, and web client are provider-neutral. The installed transport is the
directly billed OpenAI Responses API because it supports first-class image
input, response chains, structured outputs, and application-defined functions.

The complete request path is:

```text
web or voice input
  -> assemble explicit linked MCP request inputs and verify required evidence
  -> common-sense orientation with the exact request, brief relevant conversation, explicit selections, and capability families
  -> deterministic core validation, with one visible correction pass for invalid weekday/date claims
  -> deterministic selection verification, bounded context reads, and exact binding hydration
  -> schema-free selection of the smallest exact initial tool set from compact provider routing metadata
  -> execution with the accepted core, a nonbinding selection brief, and exact schemas only for those tools
  -> return once to orientation and tool selection when new evidence materially changes the understanding of the request
  -> local or MCP tool execution, with sibling calls completed as a batch and all results returned to that same model exchange
  -> deterministic receipt checks, with a semantic audit only for exceptional ambiguity
  -> optional receipt-aware repair within the remaining turn-wide budget
  -> final response
```

Every boundary is recorded in `activity_events` and shown in the web trace:
user request, common-sense core, brief state, execution, conditional audit and
repair, context, tools, exact model requests and responses, tool calls and
results, per-step usage, and the final answer.

Validated cores proceed directly to execution by default and remain visible in
the trace. For closer supervision of one request, open **Run limits** before
submitting it and enable the plan-review Continue/Cancel prompt.

Orientation receives the current local weekday, date, time zone, and an
eight-day local calendar table. Named-weekday action targets are recorded in
the common-sense core and checked with deterministic Gregorian calendar code before
execution. Native to-do and calendar scheduling also validate proposed UTC timestamps
against those accepted local-date targets before beginning their transactions.

## Android phone commands

These are the ordinary commands for building and running the app on a physical
Pixel over Wi-Fi. They use the native Linux Android SDK and do not require USB,
manual APK transfer, an Expo tunnel, or a QR code.

### Connect over Wi-Fi

Put the phone and workstation on the same Wi-Fi network, then open **Settings →
System → Developer options → Wireless debugging**.

Pair once, using **Pair device with pairing code** and the address shown in that
dialog:

```bash
/home/nate/Android/Sdk/platform-tools/adb pair PHONE_IP:PAIRING_PORT
```

For each debugging session, return to the main **Wireless debugging** screen and
use its current **IP address & port**. The debugging port is not the pairing
port.

```bash
/home/nate/Android/Sdk/platform-tools/adb connect PHONE_IP:DEBUG_PORT
/home/nate/Android/Sdk/platform-tools/adb devices -l
```

### Build and run the debug app

Regenerate the Android project after changing native code, native dependencies,
or `app.json`:

```bash
cd /home/nate/code/agent-chapeaux-fous/mobile
npm install
npx expo prebuild --clean --platform android
```

Build and install the debug APK:

```bash
cd /home/nate/code/agent-chapeaux-fous/mobile
npm run android:build:debug
/home/nate/Android/Sdk/platform-tools/adb install -r -g android/app/build/outputs/apk/debug/app-debug.apk
```

Start Metro and keep this terminal open:

```bash
cd /home/nate/code/agent-chapeaux-fous/mobile
/home/nate/Android/Sdk/platform-tools/adb reverse tcp:8081 tcp:8081
npm start -- --localhost --clear
```

Launch the development client from a second terminal:

```bash
/home/nate/Android/Sdk/platform-tools/adb shell am start -a android.intent.action.VIEW -d 'exp+time-v3-technology-agent://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081' com.timev3.technologyagent
```

Fast Refresh handles TypeScript and other bundled-code changes. Rebuild and
reinstall only after a native or `app.json` change. If the phone's debugging
port changes, reconnect with the commands above.

### Build and install the release app

The release APK embeds the JavaScript bundle, so it runs without Metro:

```bash
cd /home/nate/code/agent-chapeaux-fous/mobile
npm install
npx expo prebuild --clean --platform android
npm run android:build:release
/home/nate/Android/Sdk/platform-tools/adb install -r -g android/app/build/outputs/apk/release/app-release.apk
```

This local release currently uses the repository's generated debug signing
configuration, so it is suitable for direct installation on the phone but is
not a store-ready signed artifact.

## Repository development contracts

This README is the canonical home for product-specific architecture and
implementation contracts: what the application does and what its code must
preserve. Add or revise those contracts here under a descriptive heading
instead of creating scattered contract files or component-level READMEs that
are difficult to discover. Keep a contract beside code only when an external
format or tool requires that location.

Coding procedures—how Codex should perform repository work—belong in
`AGENTS.md`, not here. `AGENT-TOOL-MANIFESTO.md` remains separate because Agent
Slayer and third-party MCP creators use it as the shared agent/tool integration
contract. `AGENT-TERMINOLOGY.md` remains the numbered canonical glossary.

### Time v3 account, person, and node contract

Time v3 authentication is mandatory and supports public handle/email/password registration with email
verification and password recovery. It lives in this repository and uses the
same root `.env`, but person, credential, challenge, session, and device-credential
rows live only in the separate `timev3_identity` database.
Agent domain records remain in the one configured Agent database. TLOM is only
a reference for the simple delivery experience; its account code and users are
not imported.

One `people` row is both the password login boundary and the direct owner of
private Agent data. When present, its email is the recovery boundary; its unique
lowercase Time v3 handle supports human lookup and login. `person_id` is the one
machine identity used throughout authentication, persistence, and authorization.
There is no separate accounts table or second account identifier. Public registration
creates one person and requires an email, handle, and email verification.
Names are display-only and never identify a person for a write or delivery.
There are no workspaces, organizations, shared people, or implied cross-person
records.

A full person may provision a separate normal person/login.
Provisioning asks only for a name and handle, creates a light,
manager-contact-policy account, and returns a generated password once. It
does not collect policy or contacts during creation. The generated password is
immediately usable and is not subject to a mandatory reset. Its experience and contact policy are
maintained later through the same ongoing account-management surface. A
self-managed light adult and a manager-managed light child use the same account
shape; the contact policy is the relevant distinction.

`TIMEV3_AUTH_REGISTRATION_ENABLED` independently controls creation of new
accounts and defaults closed. Closing registration does not affect login,
email verification, password recovery, existing sessions, or creator-provisioned
accounts.

Each person may have one nullable canonical NFKC-trimmed lowercase email; email
remains unique when present. A person's handle is unique, is stored without the
presentation `@`, and may be changed by that signed-in person. Login accepts
either the email or current handle.
A managed person's nullable `managed_by_person_id` references the managing
person. Clearing it disconnects management without changing the managed person's
identifier, login, Agent data, or contacts. The relationship is one-to-many and
never grants the manager access to the managed person's private Agent data.

A manager-managed person's approved contacts are ordinary person-owned contact
rows, not live references to the manager's contacts. The assigned managing person may
use the normal Contacts surface in that person's scope, including selectively
copying a manager-owned contact that already has a Time v3 handle. The copy
contains the display name and Time v3 identity only. The manager does not gain
access to the person's correspondence. The manager may set a replacement
password for a provisioned account; doing so revokes its active browser sessions
but does not mandate another password change. A managed person may send only to active
contacts and rejects unknown inbound native senders; there is no mutual-contact
acceptance or automatic contact creation for that policy.

An authenticated person may replace their own password from Account → This profile after
confirming the current password. A successful replacement revokes all of that
person's active browser sessions, including the session that made the change, and
returns the browser to sign-in.

The light web experience exposes Contacts, Correspondence, and essential Account
and node access. Hiding navigation is not the authorization boundary: matching
server routes enforce the restriction. Changing an account to full or switching
its contact policy is an explicit later management action.

Browser sessions use random, revocable, host-local HttpOnly cookies. The auth
host hands Agent a five-minute, one-use authorization code rather than sharing
a parent-domain cookie. Passwords use salted Argon2id verifiers; email codes,
authorization codes, sessions, and device credentials are stored only as keyed
or one-way verifiers. Authentication mutations require the exact configured
origin and persist abuse counters and bounded secret-free security events.

A node, the mobile app, or the Google Messages extension starts pairing without
a browser session and receives a long private device code plus a short human
code. The mobile app opens the returned verification URL on the dedicated Auth
host; after normal Time v3 sign-in, the person explicitly approves the phone
there. Agent's Linked devices surface remains available for entering and
approving a short code from clients that cannot open that URL. The client may
then exchange its long code exactly once for a revocable credential bound
directly to that person. A hardware identifier is display/provenance data, never
authentication. Changing the selected person does not move an existing linked
device. Shared installation bearer tokens and unauthenticated application mode
are not supported.

Expected node request failures expose a stable diagnostic code and short request
reference at the point of use. The node LCD keeps retry and cancel available while
showing both values; web errors show the same values inline. Node and server logs
record one literal summary line with the same reference, and the server line adds
bounded media-tool detail when available. Normal successful use does not show
diagnostic metadata.

Agent schema 72 stores every private domain row in a physical `p_<table>` table
with a direct `person_id`. Existing application SQL uses same-named,
database-enforced person-filtered views; the MariaDB session
person is set for every operation. Person-prefixed unique keys and foreign keys
prevent both duplicate-name collisions between people and cross-person links,
even if an object ID is guessed. Existing schema-69 rows become person `1`.
When Auth is first enabled, `TIMEV3_AUTH_INITIAL_OWNER_EMAIL` must register
before public registration opens to everyone else, ensuring person `1` belongs
to the existing Agent owner.

### Reusable object-card contract

Every interactive first-class object surface renders the applicable domain card
from `web/src/components/object-cards/`. Views may compose cards and provide
data, controls, actions, and genuinely contextual details; they must not
recreate or restyle an object's visual representation.

Object-specific presentation changes belong in the named domain card. Shared
layout changes belong in `SimpleObjectCard`, `FullObjectCard`, or
`CompactObjectCard`. The only ordinary presentation variants are full and
compact (expanded and collapsed).

Full cards and expanded compact cards render their complete provided body,
attributes, badges, and details without visual clipping or line clamping.
Collapsed compact cards may reduce the object to its identity and compact
details until the user expands it.

A property that identifies or characterizes an object in more than one view
belongs to its reusable card. Keep
`test/web-domain-object-cards.test.mjs` aligned with this boundary so a new view
cannot silently fork the representation.

Print-only documents may use their purpose-built physical-page layout. That
exception does not authorize a second interactive card design.

### Native data surface contract

Every user-referable native domain participates in one shared discovery
coordinator used by the agent, the global Search screen, and native object
selection. Domain providers own searchable fields and actual matching behavior;
the coordinator owns normalized compact hits, source-diverse fan-out,
deduplication, bounds, completeness, and literal partial-source reporting.
Domain-specific tools and screens remain the authoritative paths for complete
records, rich filters, and actions.

Native domains expose bounded lifecycle operations with batch-shaped reads and
mutations by default. Each exception must have a concrete domain reason. Exact
identity and stable references, authorization, pagination, concurrency,
idempotency, transaction or partial-success rules, lifecycle states, and
literal receipts remain consistent across agent tools and HTTP/UI adapters.
Internal normalized binding slots never become generic model-facing object
fields: model context uses the exact provider identity names and, for native
records, the real database primary-key and compact routing-field names.
The architecture is resource-centric: each owning capability manifest declares
all create/read/update/delete-or-archive cells for its first-class objects and
all link/read/update/unlink cells for its physical relationships. The registry
compiles repetitive native Tool Description routing metadata from that matrix,
and `npm run capabilities:verify` rejects unclassified first-class objects or
join tables. Unsupported cells remain explicit, reasoned catalog entries rather
than accidental missing tools; unimplemented cells are separately labeled as
visible engineering gaps rather than misrepresented as intentional limits.
Mutation workflows that return both requested results and related supporting
objects use provider-owned Outcome Evidence Bindings to map exact output paths
to first-class object types and receipt references. This keeps intent
continuity deterministic without moving schemas or result prediction into
orientation or tool selection, and without misusing the ordinary resource
lifecycle to describe alternate workflows.
The normative cross-domain requirements live in the **Native domain
consistency invariant** in `AGENT-TOOL-MANIFESTO.md`.

An explicitly referenced completed interaction is a deliberate subject switch.
Orientation receives that interaction's literal context and reusable exact
bindings, plus current attachments and composer selections. It does not receive
every unrelated recent operational binding merely because a reference exists;
a recent binding outside the referenced interaction remains eligible only when
the current request independently names its human display.

### Android correspondence synchronization contract

The Android app imports phone contacts, call history, SMS, and the textual
parts of MMS through one authenticated server-owned synchronization endpoint.
The phone reads those operating-system providers only after their individual
runtime permissions are granted. Synchronization is a visible foreground
action: the app must report permission state, progress, completion, and errors
literally rather than implying that an unavailable source was synchronized.
Before sending, it counts the records remaining after each source cursor. During
the run it reports accepted versus planned contacts, calls, SMS, and MMS,
percentage, throughput, estimated time remaining, current batch, and retry
state. A transient upload may be retried as the same batch, but the cursor moves
only after a server-confirmed commit.

Each source has its own stable `(timestamp, provider ID)` cursor. The phone may
persist a returned cursor only after the server atomically commits the complete
batch. Retrying an unacknowledged batch is safe because correspondence identity
is unique by medium, source account, and provider ID across both the canonical
row and its sparse source aliases. For a previously unseen source identity, the
server computes a conservative fingerprint from the communication medium,
direction, exact source timestamp, normalized participants, complete body, and
call state. It links a second Android phone identity only when exactly one
substantively identical canonical record from another device matches; no match
or multiple matches creates a separate correspondence record. The first source
identity remains on `correspondence`, and only second and later observations
use `correspondence_source_aliases`.

The server preserves complete available message text as canonical escaped HTML,
source timestamps, direction, delivery or call status, duration, observed
participants, and exact observed addresses. It links an address to a contact
only when normalized matching identifies exactly one contact. Android contacts
first match their stable source identity, then one unambiguous existing method;
otherwise the server creates an Android-sourced contact. A synchronization
batch, its aliases, and its literal activity event commit or roll back together.

Every synchronized Android contact identity is retained in
`contact_source_aliases`, including identities whose canonical contact was
created by that phone. Each observation preserves the most recently supplied
name fields and Android modification instant. Exact source identity takes
precedence over later method changes. A newly observed identity may match one
existing contact by an unambiguous normalized phone number or email, but the
phone observation never overwrites that canonical contact's fields or methods.
A previously unseen phone contact is imported once with its observed names and
methods; after that, the Agent record is the source of truth. Later phone changes
remain observations until the person deliberately applies them in Agent.
Absence from an incremental batch does not delete methods or contacts.

This provider-backed path does not claim access to WhatsApp or all RCS data;
those require separate source integrations. The initial MMS path preserves
text and participants but does not upload binary attachments. Provider
deletions are not inferred from absence in an incremental batch.

The mobile Agent address book reads active canonical contacts from the server
and marks only aliases belonging to the current Android device as linked.
Publishing an Agent contact to Android is always user-confirmed: **Save to
phone** opens the operating system's contact-creation screen with the Agent's
name, organization, birthday, notes, phone numbers, email addresses, postal
addresses, and URLs prefilled. It does not request broad contact-write
permission or silently choose an Android account. After the user saves and runs
foreground phone sync, the resulting Android provider identity is attached to
the canonical Agent contact. Linked contacts offer explicit **Open Android
contact** and **Edit Android contact** actions instead of another insertion.
Agent-only contacts are never bulk-published implicitly,
and the existing phone-to-Agent sync remains the only automatic data flow.

### Google Messages for Web synchronization contract

The unpacked Brave extension under `extensions/google-messages-sync` performs
an explicit foreground import from an already-paired Google Messages for Web
tab. It discovers the rendered conversation list, loads older messages one
conversation at a time, and sends authenticated batches of at most 250 messages
to the server. The initial run may rescan all available history. Later runs
begin two days before the last successful completion so delayed status changes
and recently loaded history can be replayed safely by stable Google message
identity. The extension shows discovery, conversation, message, upload,
deduplication, elapsed-time, completion, cancellation, and literal failure
state; it must never report an incomplete DOM traversal as complete.

The server preserves all rendered text, direction, timestamp and its observed
precision, delivery state, conversation identity and title, participants,
reactions, attachment type/name descriptors, and the best transport evidence
the page exposes. Confirmed RCS is stored as `rcs`; confirmed SMS and MMS retain
those media; a message without reliable transport evidence is stored as
`chat`. Google credentials and pairing state remain in Brave. Page-scoped
attachment bytes are not uploaded, and absence from a later scan is not treated
as provider deletion.

Google Messages does not provide this repository a supported export API, so the
extension is an explicitly unofficial English-UI DOM integration. It must fail
visibly when required page structures or timestamps cannot be interpreted.
Google can change those structures independently of this application.

Cross-source deduplication is intentionally conservative. A web SMS/MMS
observation is linked to an Android-synchronized canonical message only when
direction and complete canonical body match, resolved participant sets match,
the timestamps agree within the web timestamp's declared precision, and exactly
one phone candidate satisfies all of those checks. A provider-specific identity
is retained as a source observation with its web metadata. Zero or multiple
candidates remain separate records. RCS is never folded into an Android SMS or
MMS record merely because its text is similar.

To install it without browsing into WSL, open Time V3's **Correspondence** page,
choose **Download Messages extension**, extract the downloaded ZIP, then open
`brave://extensions`, enable **Developer mode**, choose **Load unpacked**, and
select the extracted `time-v3-google-messages-sync` folder.

For repository development, **Load unpacked** may instead select the source
directory directly:

```text
/home/nate/code/agent-chapeaux-fous/extensions/google-messages-sync
```

Pair and open `https://messages.google.com/web/`, then choose **Pair extension**
in the extension popup. Approve its short code under **Account → This profile →
Linked devices**. The downloaded package already contains this
server's canonical origin and the fixed `default` account key. Leave that tab
open while synchronization runs. Choose **Since last sync**, 30 days, 90 days,
one year, or all history. **Since last sync** defaults to 30 days on the first
run and retains a two-day overlap afterward. The extension stores its own
revocable device credential in the local Brave profile.

After that one-time setup, the Correspondence page's **Sync Google Messages**
button owns the ordinary workflow next to **Sync email**. It creates one bounded
server request, displays the extension's multiline progress, and refreshes the
correspondence list after completion. The extension checks for a pending request
at least every 30 seconds. If Brave, the extension, or the paired Messages tab
is unavailable, the progress text identifies exactly what must be opened or
reloaded. Active runs retain their checkpoint across Google Messages page
navigation and explicitly resume when the new page finishes loading. Updating
the extension during a run reloads the paired tab once and resumes that same
checkpoint. The popup remains available for an explicit complete-history
rescan or cancellation.

An active run may not wait indefinitely on a frozen Google Messages page. At
90 seconds without a real checkpoint, the extension reloads the paired tab and
retries the same conversation once. If that checkpoint stalls again, the run
fails visibly without skipping the conversation or claiming a complete import.

### Android native-shell compatibility contract

Expo/Metro updates TypeScript and other bundled application code without
replacing the installed Android package. Changes to an Android manifest,
Kotlin module, native dependency, application identity, or packaged resource
require a newly built APK. The native module publishes a monotonically
increasing `nativeShellVersion` and explicit capability names; JavaScript that
requires a newer shell must report that mismatch literally and must not present
missing native access as an ordinary permission denial.

The corresponding Wi-Fi, debug, and release command lists are kept in
**Android phone commands** near the top of this README; they are an operator
runbook, not part of this implementation contract.

### Music upload and playback contract

An uploaded MP3 remains one authoritative `files` row and one file in Agent
media storage. Its `description` contains versioned JSON conforming to the
single music metadata schema registry under `config/`; the application does
not create a parallel music database. MariaDB `TEXT` is sufficient for the
bounded metadata contract, so music ingestion does not require or imply a live
schema mutation.

Upload-time parsing verifies MPEG audio and may preserve common ID3 text fields
as initial hints. Embedded tags and filenames are evidence, not authority. A
request may attach a bounded ordered group of MP3 files. Every member is linked
to the immutable request event and becomes an exact native file binding. The
agent reads exact file metadata through one ordered bounded ID batch and updates
the complete intended group through the owning atomic batch file
metadata operation, using the user request, filenames, tag hints, and bounded
public-web evidence when that capability is selected while leaving unknown
facts null. It never sends MP3 bytes through model or web-search context.

Public discovery uses OpenAI's hosted Responses API `web_search` tool through
the application's existing `OPENAI_API_KEY`; it needs no separate search-engine
account or credential. Search, open-page, and find-in-page actions and their
sources remain visible in the ordinary request trace, while the final response
retains clickable source citations. `web_page_read` remains available for a URL
the user supplied or deterministic extraction from a known public page. Music
enrichment sends only minimal public identifying terms such as release title,
creator, catalogue number, and performer. `web_search` is removed from
orientation, execution, and deferred capability expansion unless the current
user request explicitly asks to search the web or search online. A prior search,
a URL, or the model's attempt to repair unrelated work never opts in a later
request.

The registry keeps every supported schema version in one file; adding a metadata
version must extend that registry rather than add another version-named file.
Schema v2 separates two structures that commonly overlap in playback. The
nullable `release` object owns album title, edition, disc or side, and track
placement. `work` owns the actual symphony, concerto, sonata, suite, opera,
song, piece, or other composition. `sequence1` and `sequence2` are subdivisions
of that work: for example album release → symphony work → movement, or album
release → opera work → act → scene. A movement may have a subordinate section.
Playback choices such as stopping after an individual movement are user state,
not stored facts about the file. Valid schema-v1 descriptions remain readable
through a deterministic v2 projection; new ingestion and agent updates use v2.

The mobile and web music libraries include only stored audio records whose
descriptions validate as music metadata. Voice requests and other ordinary audio recordings
remain durable files but are not music-library entries. The player presents
release, work, and sequence titles separately and sorts them by release
placement and work sequence. Releases, works, and individual tracks expose one
library action, `+`, which appends the selected ordered files to a single
deduplicated concert queue; library selections never begin playback directly.

The concert queue is the only playback source. It visibly includes one
disclosed AI-voice introduction before each music item, assembled from the
listener's selected schema-v2 metadata fields. Speech audio is generated only
when playback needs it, is held in a bounded temporary server cache, and is
skipped without blocking the music when generation is unavailable. During
ordinary playback its membership and narration choices remain fixed. Clear is
immediate and offers Undo. The authenticated
player streams both stored music and temporary narration with HTTP range
support, stops at the exact end of the concert, and never silently continues
into library music outside that queue. Playback choices remain user state and
do not change stored file metadata. Both clients expose a 0–100% AI-voice
volume relative to full-volume music; it affects narration only and remains
adjustable during ordinary item-by-item playback and defaults to 70%. Both
clients can copy a plain-text numbered description of the concert's music
tracks. On web, the concert builder is a fixed-height bottom overlay above the
library, so changing its contents does not move the music list.

Mobile additionally offers explicit preparation for screen-off playback. It
stops and resets ordinary playback, preserves the queue, reuses matching
introductions already generated during that concert, generates only the
missing introductions, and skips any introduction that remains unavailable.
The server writes the selected relative AI-voice volume into temporary
prepared narration WAV files. The mobile client then gives those narration
files and the original music files, still as separate ordered resources, to a
native non-looping playlist with lock-screen next and previous controls. Track
row Play begins directly with that music item; it does not replay the item's
introduction. While a prepared concert exists its queue, narration fields, and
AI-voice volume are locked. Discarding it removes the prepared variants and
unlocks those choices without clearing the queue; Clear removes both the
prepared concert and its queue. Prepared playback URLs are short-lived opaque
capabilities so the native playlist can fetch them without exposing the main
application credential. Web playback retains the ordinary item-by-item
behavior and makes no promise that a browser will continue after the computer
sleeps.

Concert narration has its own `SLAYER_MUSIC_NARRATION_VOICE` setting and uses
the restrained male `cedar` voice by default. It does not inherit the more
animated `SLAYER_TTS_AGENT_VOICE` used by the Agent role in video production.

The queue scans its ordered music items and groups only consecutive entries
with the same complete structured work identity. Each run receives one large
work header with its release, type, sequence count, catalogue, and creators;
the narration and music rows remain individually visible below it. Consecutive
song works from one release use the release identity as their shared header.
Display-title equality alone never merges unrelated files, and a later return
to the same work begins a new visual run rather than joining nonconsecutive
queue entries.

### Time v3 Node hardware

The Raspberry Pi hardware description for The Time v3 Node lives in
[`time-v3-node/HARDWARE.md`](time-v3-node/HARDWARE.md).
That file is the sole hardware and pinout authority. Node software lives beside
it under `time-v3-node/`; copied thermostat code is an isolated legacy snapshot
and is not a hardware or implementation input.

The node is a headless Python appliance with one flat 20×4 character menu. Its
text-and-link renderer is the display contract for physical LCD output and web
previews: prose wraps at twenty characters, vertical navigation moves one
rendered row, and a link occupies one row with at most nineteen label characters
plus a right-facing marker. Node Internet content is restricted to approved
Time v3 pages using that text-and-link model; arbitrary HTML, CSS, scripts,
forms, and external browsing are outside the node contract.

The root menu includes on-device Wi-Fi setup backed by NetworkManager. It lists
visible networks and accepts passwords without a lettered keyboard: `1` through
`26` followed by `+` commits an uppercase letter, followed by `-` commits a
lowercase letter, and `*` commits pending digits literally. Values outside the
letter range remain numeric-only until edited or committed. `/` opens symbol
selection, Backspace edits, and Enter connects. The entered password remains
visible on the LCD. Num Lock is never an application mode: its key is ignored and either
key-code form has identical behavior.

Native person-to-person messages use correspondence medium `timev3`. A sender
may choose only an active native contact with a receivable `timev3_person`
method whose normalized value is an active Time v3 person id. Delivery writes
one outbound row for the sender and one inbound row for the recipient with the
same opaque external identity. A first accepted message may create the sender's
native contact for a self-managed recipient, but it never bypasses a blocked
native contact and never auto-adds a sender for a manager-managed recipient.
The node lists approved contacts alphabetically and reads each contact's paired
inbound and outbound history newest-first. A message body uses all four LCD
rows. Its first row begins with a left or right arrow plus one space for inbound
or outbound direction, so the first row has eighteen body cells and later rows
have twenty. Left and right move only within that conversation; Backspace returns from
a message to contact selection before it returns to the root menu.
Text is escaped into the canonical correspondence body. Voice uses an Ogg/Opus
recording joined through the existing correspondence-file relationship rather
than a separate correspondence medium. In a node conversation, `+` starts and
stops a recording, the recording dot and elapsed time replace the word
"recording," Enter plays or stops the review, `+` sends it, and Backspace
cancels it. Recording stops at the code-owned one-minute limit and enters
review without sending automatically. Voice-message screens and web bubbles use
right and left arrows for outbound and inbound direction. Each person owns a
separate file record and stored copy. Web and node uploads are normalized to
mono 16 kHz Ogg/Opus and the server independently enforces the duration limit.


### AWIM / Astronomical Clock

The phone records one AWIM entry per exposure or HDR bracket. Its request ID
and phone timestamp survive a retry. AWIM owns shoots, photo measurements,
filename matching, and tag finalization. Agent calls AWIM directly at
`http://127.0.0.1:5011` using `AWIM_ADMIN_TOKEN` and sends the authenticated person's ID as `X-AWIM-Owner`. AWIM stores the clock transparency PNGs,
original JPEGs, and saved calibration JPEGs in Time v3's private clock R2
bucket. Upload a transparency to attach it to the selected capture above the
editable photo measurements. The upload is saved independently of the batch
calibration and AWIM tag. Finalization verifies the clock PNG and links it to
the photo for its existing clock memberships.

For a phone azimuth measurement, AWIM receives the selected reference
direction, reference offset if known, and measured rotation. It saves the
snapped and final azimuths when it has an offset. For an unknown offset, it
saves the guessed direction and rotation. In Capture Review, entering the
offset resolves pending photos with the same reference object name in the
shoot. An unnamed reference is resolved for the selected photo.

AWIM saves the transparency and any original JPEGs' embedded metadata in one
flat `photos_awim.SourceImageMetadata` archive. Originals can be attached
before or after finalization. Their bucket and object key live in
`photo_original_images`. Agent streams uploads and previews through AWIM.
Tag finalization uses a reviewed time when supplied, then the first usable
original JPEG time in attachment order, then the transparency's capture time.
Embedded times must resolve to UTC. Re-scanning can refresh the selected file's
fields in the shared archive.

Camera Calibration appears below AWIM Capture. The browser records clicks
in upright image pixel coordinates. AWIM fits and saves the camera calibration for the authenticated
person. Reopen a saved calibration to review its original JPG, measured points,
and stored angle grid. Set the astronomical location and camera calibration
beside the batch selector and save them together when both change.
AWIM uses it to finalize each photo and saves the calibration ID with the
generated tag. Capture review shows azimuth and artifae on the photo after
the image, measurements, and batch calibration are saved. Camera Calibration
shows the fitted X and Y angles on its image. Each view displays the grid
labels directly and lets the user hide the grid. The preview and tag use the
same calculations.

Time v3 owns the clock photo catalog. The Astronomical Clock view groups
all photos by location and lists their clocks, tags, and glockenspiels.
Open a photo to change those memberships or assign it to a town square.
Select photos across locations to add them to a clock or tag in one update.
Create town squares, clocks, and tags from the catalog. Membership edits
update the relationships used by the existing Time v3 clock queries.
Photo location edits also recompute the distance from the town center.

Set `AWIM_ADMIN_PERSON_ID` in Agent to the integer
`timev3_identity.people.person_id` authorized for both services. Set
`AWIM_ADMIN_TOKEN` in Agent and AWIM, and `CLOCK_API_ADMIN_TOKEN` in Agent and
the Time V3 clock API. Use a separate token of 48–128 ASCII letters and digits
for each service. Tokens match case exactly. Clock management and AWIM image review require a
browser session. The authorized person's linked devices can use AWIM capture.
Clock catalog changes use the existing Agent origin check. Time v3 must
listen on `127.0.0.1:5001` on the Agent host. Follow `api/CLOCK_ADMIN.md` in the
Time v3 repository for its migration, public nginx blocks, and clock media
delivery and storage settings.

## Hats and the user manual

Users may make one or more roles explicit with the convention:

```text
Time v3 Agent, as my [hat], [request].
```

Hats are optional and are never inferred. Requests without a spoken hat use the
ordinary capability selector exactly as before. More than one hat can be spoken
in one request, and ordinary tool selection may add other supporting tool
families without labeling them as hats. `config/hats.json` is the versioned
catalog of public names, aliases, destination capabilities, descriptions,
examples, and SVG artwork. The request compiler and the web client's **Hats**
manual screen both use that catalog; live availability and backing tool names
come from the actual callable tool registry. The web client displays hat artwork
only for hats the user explicitly spoke; it does not place the hats on a
character. With several spoken hats, it shows the first at full size and the
others as companion badges.

The same catalog also grounds chat answers about how to interact with Time v3
Agent and how the hats system works. The focused read-only self-knowledge tool
returns the manual rules, invocation form, examples, and registry-derived live
availability as facts; the model answers the user's particular question in
natural language rather than returning a canned help response.

## First local run

Requirements: Node.js 22.5 or newer, an OpenAI API project/key with API billing,
and an initialized MariaDB database. The bootstrap baseline is schema 69; run
the migration runner before verification to install the current schema.

```bash
cp .env.example .env
# Set OPENAI_API_KEY, the Time v3 identity settings, and the MARIADB_* values.
npm install
npm run build:web
npm run install:pdf-browser
npm run db:migrate
npm run db:verify
npm test
npm start
```

The React source lives in `web/`. `npm run build:web` generates
`public/ui/index.html` and its assets; `public/ui/` is intentionally
gitignored and therefore must be built separately in every checkout. Local
`npm start` also runs this build through its `prestart` hook. This React client
is the only application interface retained in the repository; the earlier
standalone browser client and its public asset routes have been removed.

To save each commit's patch in chronological order, replace `<first-commit>`
with the hash of the first commit you want to include.

```bash
git log --reverse -p <first-commit>^..HEAD > text-gitlog.txt
```

The test suite creates and drops isolated databases. The configured application
account may do that locally, or `MARIADB_TEST_*` can name a separate
test administrator as shown in `.env.example`. `npm test` runs a single database
privilege preflight before the full suite, `npm run test:unit` runs the
database-independent files, and `npm run test:integration` runs the files that
use isolated MariaDB fixtures.

Open `http://127.0.0.1:8787/app`. The root URL serves the public landing page.
Sign in with a Time v3 account. The same client includes the Agent request
feed, the calendar, the grouped to-do list, a searchable contacts address book,
and a grouped personal journal with native entry creation. Contacts support
people, organizations, and services with tags, birthday, notes, and stacked
contact methods, atomic bulk tag/deletion actions, global tag rename/merge, and
duplicate review. Click a tag on a contact card to filter Contacts by that tag.
Calendar event editing includes contact roles, Fastmail
invitation drafts, archived search, and version-safe permanent deletion. To-do
groups support creation, ordering, automatic sequence assignment, related
contacts, and explicit calendar relationships. The Content Library exposes its
complete group and item lifecycle, while Files supports metadata editing and
stable Agent references from its file cards. Possible duplicates are reviewed and merged explicitly; source records
remain as logically deleted inactive history so existing references are preserved without
appearing in ordinary agent search, context, or action targets. Stored birthdays
continue to appear on the calendar. Agent requests may include one PDF, JPEG, PNG,
WebP, GIF, CSV, TSV, JSON, JSON Lines, vCard/VCF, or plain-text attachment. One request may instead
include an ordered group of up to 100 PDFs or an ordered group of up to 100 JPEG/PNG images for native
PDF assembly. Text is decoded as UTF-8,
UTF-16, or Windows-1252. Image originals remain in the existing media store and
are loaded only while the queued request is processed. OpenAI receives images at
the configured detail; `original` is the default so small receipt text remains
visible. PDF originals are verified and retained as durable files without being
decoded as text. Small text files appear in full in visible model context;
large files contribute a bounded preview while native file tools can process the verified
full attachment. Full to-do cards expose the completion instant when present
and the row's latest update instant as **Last changed**.

Delimited-text processing is file-native rather than model-paged. The table
tools inspect and transform the complete checksum-verified file, and an optional
top-level declarative row filter selects records before field mapping. The
read-only transform preview owns its bounded output and exception samples, so
it does not expose the general read-result filter argument. Selected,
excluded, transformed, and exceptional record counts remain distinct and must
account for the complete nonblank source set. Source rows and generated records
do not pass through model arguments.

The native Files capability can combine two through 100 exact durable PDFs into
one PDF or create one PDF from two through 100 exact JPEG/PNG images. Explicit
user order is authoritative; otherwise the agent may preserve selection/upload
order or choose deterministic natural-filename or creation-time ordering as the
request warrants. PDF merging copies every source page. Image conversion puts
one uncropped image on each page, applies JPEG orientation without destructive
enhancement, and appends compact source-image pages containing filenames,
dimensions, hashes, and page assignments. Both operations verify source byte
counts and SHA-256 values, enforce byte and page ceilings, register exactly one
durable output file, and return that file as typed outcome evidence.

The **To do** screen's **Print PDF** action captures its current visible
projection after the group, text-search, and completed-item filters have been
applied. It renders those groups and tasks in their current display order as a
printable checklist, stores the PDF as a durable file, and downloads it. It
does not independently query or add hidden to-dos while printing.

The **Calendar** screen composes a shared React weekly-paper component from the
authoritative two-week calendar, the Monday-to-Sunday week containing the
selected date, and individually pinned open to-dos. Calendar
events and personal to-dos remain separate first-class objects; neither owns a
relationship to the other.
Calendar events may opt into a milestone display anchored to their start or
end. The Calendar screen places those explicitly selected events above the
two-week grid beside the main Calendar heading, with countdown, count-up, or automatic relative time. Timed
events show days, hours, minutes, and seconds; all-day events show whole local
calendar days. Recurring masters contribute only their nearest relevant
computed occurrence: the next for countdown/automatic display and the most
recent for count-up display.
The paper shows the selected Monday-to-Sunday week followed by the next week.
The calendar contains only events. Each seven-day row grows to its busiest day
and reserves at least three additional event-row heights of blank space below
it, giving every day in that week matching writing room.
Timed event chips place the end time below the start time. For an event spanning
multiple days, each day shows only its local boundary: `start-`, `-end`, or `-`
when the event both started before and ends after that day.
Below it, the full-width **Pinned to-dos** section shows pinned open tasks
under their group headings and skips groups without any matching tasks. The
priority controls on the To do screen set the order within each group, including
numbered groups. Each task has a full-width box with the task on the left and
its writing line on the right. The print preview is a transient editable copy
for browser printing; source calendar and to-do records remain unchanged.
Choose Letter or A4 and click **Download weekly PDF**
to render, store, and download the current weekly snapshot. The agent can invoke
the same behavior through the compatibility tool identity
`daily_paper_generate`. Chromium is
required only on the server and can be overridden with
`SLAYER_PDF_BROWSER_EXECUTABLE` when a system browser is preferred.

The native **Printable reports** capability handles requested PDFs that do not
belong to a more specific document workflow. After the owning domain tools have
returned the requested information, `printable_report_generate` renders one
bounded report containing table, list, or checklist sections. The application
owns validation, safe text rendering, pagination, PDF verification, durable
file registration, and the typed completion receipt; the tool never accepts
model-authored HTML, CSS, scripts, remote assets, or generic database queries.
Rows may cite only stable first-class object references already verified in the
same execution, and the receipt distinguishes sourced from unsourced rows.

Each finished Agent exchange also exposes a chat-style **↩ Reply** action. It
places an `In reference to:` block with the full source request ID in the
composer. On submission, the server validates that ID and records it as bounded
request metadata; orientation and execution then receive the source-referenced
request and response even when that exchange is outside ordinary recent history.

Every first-class object card exposes the same selection checkbox. Checked
cards stage a bounded batch for the next Agent request. The composer shows the
selection count and names any attached objects outside the draft text. In a
submitted request, their highlighted `@` names appear in the request body.
In the composer, click a reference or drag it into the editor
to insert it at the current cursor. The optional `@` picker can also search
native objects in fixed domain groups and insert an inline mention. The picker preloads a bounded
list of recent display titles and exact identities into browser memory. It
matches any part of a title locally. When the list is incomplete, a 200 ms
pause triggers a single-query title lookup across the same eligible objects.
That fallback uses a bounded asynchronous read pool so a large title scan
can finish without blocking unrelated requests. Numeric queries such as `@22`
match Library and To-do sequence numbers. Numbered items display as
`#22 Title` in cards and search results and begin with `@#22 Title` in object
references. The stored title and sequence remain separate. You can type the
number before or after title or group words,
for example `@#22 Watch Jobs` or `@Watch Jobs #22`. Both paths retain the exact
type, source, primary ID, stable reference,
and display name in request metadata. When a checked calendar card is a computed RRULE occurrence, the
metadata also retains its exact original UTC occurrence start as a typed
qualifier; that qualifier distinguishes multiple checked occurrences of the
same recurring master without copying the card's presentation text. The server
validates each identity tuple and occurrence qualifier, automatically rereads it
through the bounded native-object context view, and exposes the verified exact
binding to execution. The orienter refers to selected objects only by their
stable references. Selection identifies an object; it never authorizes a write.

**Saved prompts** is an account-owned list in the Agent composer. It stores
a title, editable request text, and optional composer object references.
Insert a prompt at the cursor to prepare a draft without sending it. The
usual request submission verifies the saved references alongside other
selections. Saving, editing, and deleting prompts uses the current revision.
Migration 87 adds **Find transcript passages** to the initial owner’s list.

Calendar candidates have no future cutoff but expire from the selector one
month after they end (or start when no end is stored). To-do candidates include
only open `todo` and `ai_suggested` items; completed items never appear.

`.env` intentionally lives beside `.env.example` in the repository root. It is
ignored by Git and loaded by the process before configuration is evaluated.

## OpenAI Responses connection

Set `OPENAI_API_KEY` and the desired `SLAYER_MODEL` in `.env`, then restart the
process. The key remains server-side,
is absent from health and traces, and is redacted from provider errors. Every
Responses API call contains the currently callable function schemas projected
to OpenAI's supported syntax. Agent Slayer retains the owning schemas for
application validation. Responses function schemas explicitly set
`strict: false` so the provider preserves optional properties in patch tools.
Function results return through `function_call_output` in the same persisted
response chain before that execution or repair call can finish. Orientation and
completion audit calls have no callable functions and use strict structured
outputs instead.

`SLAYER_OPENAI_IMAGE_DETAIL=original` favors receipt legibility. Change it to
`high` or `low` when input-token efficiency matters more than tiny visual
details. Stored request PDFs are sent to the execution model as direct Responses
`input_file` evidence, which supplies extracted text and every page image in one
model interaction. `SLAYER_OPENAI_PDF_DETAIL=high` is the default so dense
tables and small print remain legible; `auto` and `low` are available when token
efficiency matters more. Orientation receives only the PDF's verified metadata,
while execution receives the complete file and preserves it through that
Responses tool loop. PDF bytes are redacted from traces.
`SLAYER_MAX_REQUEST_ATTACHMENT_BYTES` is a generous operational memory
ceiling, not a usage allowance, and can be raised. The dedicated **AI Usage**
screen totals recorded tokens and estimates USD cost. Its per-million-token
prices are set only on that screen and saved in browser storage. These same
rates calculate both usage totals and individual response estimates, including
historical requests. There are no server, environment, or built-in price
defaults. Without saved prices, dollar estimates remain unavailable. The server
records token usage without assigning prices or calculating new costs. These
estimates apply the entered rates to all models in the recorded history; they
are not a reconciliation with the provider invoice.

## Conversation state

Each workflow phase is an explicit model interaction. Agent Slayer supplies
bounded application-owned context and the accepted common-sense core instead of relying
on an opaque provider thread to remember what a short follow-up meant. If an
execution call requests an additional cataloged tool inside an accepted
capability family, its continuation receives that exact schema, the original
request, and bounded receipts for tools already used in that request. Legacy
direct execution may also request one additional cataloged capability.

Agent Slayer stores the core's brief conversation summary, objective, current
constraints, commitments, and unresolved questions after orientation. This
state is an index, not authority: the next orienter receives a bounded relevant
conversation view and exact current selections. Starting a new conversation
creates a ledger boundary without deleting application history.

Active `time_zone`, `time_format`, `date_format`, `measurement_system`, and
`temperature_unit` profile facts are presentation preferences and accompany
every model interaction. Human-facing concrete dates use `Mon, 31 Aug 2026`;
the final response boundary deterministically normalizes unambiguous prose
dates while preserving ISO values in code, JSON, timestamps, URLs, filenames,
tool data, receipts, and schemas. Measurement and temperature preferences guide
new prose and display conversions without rewriting authoritative stored or
quoted values.

`config/profile-fact-questions.json` also defines the standard core-profile
onboarding brief. It collects a preferred name, default geographic location,
time zone, time format, measurement system, and temperature unit when the user
explicitly starts profile setup. Outside onboarding, the same catalog selects
only profile types relevant to the current request. Geographic requests such as
rain forecasts select `default_location`; a saved time zone never substitutes
for a city or region.

Deferred operations returned by an MCP remain owned by that MCP. Agent Slayer
does not copy their plans, payloads, readiness state, or lifecycle into a native
table or artifact event. It derives a small opaque action reference from the
existing immutable tool receipt so a later approval can select the exact
provider identifier; the MCP still validates and executes the operation. A
provider result that requests confirmation without a complete, schema-valid
same-provider action handoff is recorded as a terminal contract failure instead
of being presented for approval. Its exact result remains recoverable from the
receipt. Each orientation receives a bounded index of recent receipts without
their payloads, allowing execution to page a relevant exact receipt and recover
provider-owned workflow state rather than asking the user for an opaque ID.
Recovered evidence still cannot substitute for explicit mutation approval.

The default model is `gpt-5.6-terra`; change `SLAYER_MODEL` explicitly if
desired.

## Model transport boundary

`SlayerRuntime` depends only on the transport contract in
`src/model-transport.mjs`: identity, lifecycle, health, exact request
description, and `runTurn`. Tool definitions and tool results stay in Slayer's
provider-neutral format. A transport adapter performs protocol translation and
returns a normalized final response, usage report, and provider trace.

The installed adapter is `openai-responses`. The provider-neutral contract is
retained deliberately: another provider should require a protocol adapter while
modality-independent context, database, tools, queueing, and ledger behavior
remain owned by Slayer. This is an explicit application boundary, not a plugin
system.

## Request and context compilation

Agent Slayer owns request and context compilation in application code.
Orientation receives the exact request, verified attachment context, a brief
relevant conversation view, prior objective and open questions, explicit hats
and selections, and concise descriptions of connected capability families. It
does not receive callable schemas, exact tool names, audit policy, or unrelated
historical bindings. A plural phrase can retain one exact prior batch, but it
does not promote every historical binding of that object type; saved sets,
explicit selections, and literal producer-group evidence preserve the intended
members. It emits a strict common-sense core: the end goal, a
batch-shaped action list, stable target references, relevant constraints,
genuine questions, bounded context requests, and capability families. Every
action receives one application-assigned request-local identity and contains
only the compact semantic outcome roles already established by the request or
an exact selected set; their identities are assigned the same way. Those
outcomes describe the requested meaning and request-established cardinality
without naming a capability resource type, row, exact tool, result shape, or
call order. Verified target references retain their independently known types,
but orientation does not choose a type for a new or unresolved result. An
unresolved target slot carries only an ordinary-language semantic kind until an
owning read resolves it. When number or collection shape materially affects
scope or completion, each action also carries a small structured set of
ordinary-language semantic roles and mappings. Roles distinguish singular
containers from singular, plural, potentially plural, or unresolved members;
mappings state coverage, one-to-one or other correspondence, and whether member
boundaries must survive. Each orientation mapping contains complete source and
destination role definitions. Every participant structurally includes its
immediate container object, which recursively includes its own container until
the outermost role explicitly contains `null`; orientation emits no ordered
container arrays or role-name foreign keys. The version-5 Orientation response
uses three action fields: `instruction`, one `targets` list for exact objects,
object sets, directed relationship sets, or unresolved targets, and one `scope`
list for participants, mappings, or result cardinalities that need verification.
Leave `scope` empty when the instruction and targets sufficiently express the
work. Application code normalizes the response into the version-4 accepted
core before tool selection, including its existing target fields, role table,
containment references, count equalities, and role-name mappings. This makes
dangling semantic-role references unrepresentable in model output. A singular
nested container can describe one owner per member of a plural role. When the
same role and immediate container appear at action scope, that declaration
supplies the count in the accepted role table. One overall requested result
and one destination
container never make their members singular. Copy, move, transfer, migration,
and conversion preserve member boundaries unless the user requests a merge,
summary, bundle, consolidation, or another structural collapse. The exact
request remains authoritative.
After orientation, the application also creates a compact persistent intent
state with five always-present buckets: `requested`, `observed`, `current`,
`remaining`, and `cause`. `requested` is a stable projection of the accepted
core and is never rewritten by execution. Literal receipt evidence fills
`observed`; authoritative evidenced facts fill `current`; audit reconciliation
places only unfinished obligations in `remaining`; and `cause` contains only
receipt- or audit-supported explanations with an explicit active or resolved
status. The state is recorded at workflow
boundaries and supplied to tool selection, execution, exceptional audit, and
repair. This explicitly replaces a single prose handoff with a small JSON
state envelope while retaining the prose objective as its readable summary.
Requests with an explicit semantic mapping receive exceptional receipt audit so
textual inclusion cannot substitute for required member coverage or boundaries.
The singleton-create fan-out guard defers to a boundary-preserving plural
mapping even when its singular destination container already existed before the
request and therefore produced no same-request container-creation receipt.
A tag,
relationship, field value, lifecycle effect, or possible tool representation
remains in the ordinary-language action instead of being invented as an
outcome. A list of unresolved names, email addresses, or search keys does not
establish a distinct-object count because several keys may resolve to one
object or one key to several.

Application code then verifies explicit selections, reads the requested bounded
context views, and hydrates exact object bindings without another model call.
After context preparation, a separate schema-free tool-selection call receives
the accepted core, prepared context, exact bindings, versioned capability
guidance, and compact validated routing metadata. It returns a short nonbinding
operational summary and the smallest exact initial tool-name set without
predicting arguments or result shapes. Execution receives exact schemas only
for that set. `config/capabilities/<id>/guidance.md` remains the capability
guidance source; `config/system-prompt.md` contains only universal behavior.
The selection call is omitted only for one self-contained confirmed
provider-prepared change whose active reference already fixes one available
target tool and its complete arguments, and whose current request is only a
bounded confirmation phrase. Any added instruction or condition retains the
normal selection path. Such a confirmation also does not gain
a synthetic outcome object merely restating the prepared effect; its exact
matching successful receipt is the completion evidence. Mixed requests,
changed constraints, unresolved targets, and ordinary actions continue through
schema-free selection.
Provider tool continuations can request another exact tool inside the accepted
families while preserving same-request receipts. Prior
opaque receipts can be recovered through the execution-only receipt reader
without adding them to orientation.

Execution evidence remains structurally connected to the accepted outcome
identities. Owning resource lifecycle declarations and successful result
bindings, not orientation, bind each unambiguous semantic outcome to its
concrete resource type. Before any member of one homogeneous sibling mutation
set runs, the runtime may compare explicit request-established outcome
cardinality with mechanically declared singleton create effects and reject an
obvious fan-out as one set; mixed or ambiguous representations are never
rejected from an orientation guess. Inferred outcome structure remains advisory
and does not compete for automatic receipt correlation. Exact bound mutation
arguments, literal results, and owning contracts remain completion evidence
even when a tool does not repeat every unchanged input object in its result. A
cardinality shortfall, excess, or ambiguous representation in mechanically
correlated result bindings is therefore an exceptional evidence question, not
proof that the operation failed. Semantic audit compares the complete receipts
and may accept the evidenced final state without repair. These checks constrain
the accepted final state, not the model's implementation method, and never
rewrite provider tool schemas or inject application fields into their
arguments.

The selected tool list is enforcement, not a hint: a model call outside the
current interaction's callable set is rejected before the application function
can run. Orientation and audit have no callable domain tools. Cataloged
capabilities become callable only after their exact schemas are present in an
execution interaction or continuation.
The trace records the selection reasons, selected versus available counts, the
exact provider-facing schemas and serialized bytes actually sent, instruction
character counts, and whether schemas were sent with a new thread or retained
on a resumed thread.

### Shadow search before orientation

Ordinary typed requests and transcribed voice requests start the existing
native search in a separate worker before orientation. The workflow never
waits for the search or includes its results in model inputs, tool selection,
bindings, or completion evidence. The worker uses the requesting person's
database scope. Search's **Agent request lookup** mode runs the same lookup.

The lookup keeps up to four candidates per source. Calendar searches concrete
events and computed occurrences from seven days ago through 90 days ahead in
the user's time zone. Journal searches active groups and trackers. Contacts
use lexical matching across active contacts and contact methods without a
recency preference. Synchronized correspondence is a separate source and
surfaces linked contacts when available. Contacts, tracker names, and content
titles support bounded single-typo matching in this mode. Whole names have
priority and a request can return zero candidates when its terms or matches
are weak.

The **Shadow search** event in the request trace records the query, search
terms, elapsed time, calendar window, per-source status, and candidate IDs and stable
references. Computed calendar occurrences include their series ID and
original start instant. A busy worker or timed-out search is recorded in the
trace.

## Model usage

OpenAI calls record literal input, cached-input, output, reasoning, and total
tokens plus an estimated cost using configurable prices. The AI Usage screen
shows consolidated totals and a per-call history, with the 100 most recent
calls selected by default. Its editable per-million-token rate table identifies
browser-entered prices as their source; no rate is inferred from recorded
history. Estimates are editable because provider prices can change; historical
token counts remain the durable authority. Each request card and trace also break usage down by orientation,
tool selection, execution, audit, and repair, including reasoning effort, tokens, elapsed time,
and recorded estimated cost. Orientation and tool selection default to `medium`
reasoning, execution uses the main configured effort, audit defaults to `low`, and repair
uses its own strong effort. These are configurable with
`SLAYER_ORIENTATION_REASONING_EFFORT`,
`SLAYER_TOOL_SELECTION_REASONING_EFFORT`, `SLAYER_REASONING_EFFORT`,
`SLAYER_AUDIT_REASONING_EFFORT`, and `SLAYER_REPAIR_REASONING_EFFORT`.

## Native capability architecture

Each native capability is a self-contained package under
`config/capabilities/<id>/` with exactly two files:

- `capability.json` is the schema-checked identity and routing contract.
- For capabilities that own native data, `capability.json` also owns the
  exhaustive object and relationship lifecycle matrix used to compile native
  CRUD routing and verify completeness.
- `guidance.md` is bounded execution guidance for coordinating that
  capability's tools.

The versioned schemas and shared loader are the structural source of truth.
Each tool registration beside its implementation owns the tool's title,
selection description, exact input/output schemas, annotations, result states,
and function. No central map can silently add semantic contracts by recognizing
a tool name, and no native tool supplies semantics inherited by other tools.
The `daily-paper` package and `daily_paper_generate` tool are the smallest
complete reference examples.

Run `npm run capabilities:verify` to validate every package. See
[`config/capabilities/README.md`](config/capabilities/README.md) for the
package contract.

## Tools

Local tools are ordinary JavaScript functions:

Native database-backed tool results preserve stored column names. Their owning
tool's input/output schemas and execution description explain those fields.
MariaDB table and column comments document storage meaning; longer notes and
view descriptions live beside their definitions in the baseline SQL. Explicit
`database_schema` calls can read live comments. Ordinary results carry no extra
schema-description payload and no generated schema file is required.

The interactive object network reads one-hop local adjacency from the read-only
`object_relationship_edges` view. Its `object_relationship_edge_index` stores
one compact canonical row—relationship enum plus two local numeric IDs—for each
distinct connection between reviewed first-class object types. Forward and
reverse indexes avoid recomputing the relevant domain joins on every click;
application relationship metadata remains only in its authoritative owning
table. Provider mailbox membership, correspondence participants, trace links,
tags, and other non-network facts are intentionally absent. Database triggers
maintain existence rows in the same transaction as source changes, including
the case where several source facts imply one logical connection. The index is
never a mutation path. The compact `object_relationship_edges_source` view is
the rebuild and parity-audit definition, and database verification refuses
completion when its exact tuple set differs from the index. Application code
maps each enum to its fixed ordered endpoint types, applies the first-class
object catalog and hard result bound, batch-hydrates through owning reads, and
enforces simple-connection rules; neither view is recursive traversal.
When a contact is the network focus, the application separately reads at most
the twenty newest correspondence records from the authoritative timeline using
an indexed participant-existence check. Those non-removable cards are merged
ahead of compact adjacency results without persisting participant relationships
in the edge index.

Native discovery has one in-process search coordinator shared by agent
`global_search`, the user-facing Search screen and `/api/global-search`, and the
internal native-object picker. Calendar, contacts, files, conversation history,
to-dos, things, journal, content, timed transcripts, video scripts, profile facts, correspondence,
and connected live email retain their own matching and completeness rules
behind provider adapters. The coordinator handles bounded
cross-domain fan-out, compact normalized hits, stable references,
deduplication, source-diverse interleaving, and literal partial-failure
reporting. This is separate from the pre-model capability selector, which
controls which exact tool schemas are callable.

- `web_page_read` fetches one explicit HTTP(S) URL and returns bounded extracted
  text, metadata, and links so the model can follow pagination or directly
  related pages. It is not a search tool. Each redirect is checked, private and
  local network targets are rejected, DNS is pinned for the request, and binary
  responses are not returned to the model.
- `todo_group_list`, `todo_group_create`, `todo_group_update`,
  `todo_group_sequence_set`,
  `todo_list`, `todo_add`,
  `todo_position_set`, and `todo_update` provide the native personal to-do path
  without requiring the model to invent SQL. The agent inspects existing groups before
  assigning an otherwise ungrouped task; Inbox is the catchall when no group is
  a clear match. `todo_group_update` atomically renames or deletes exact groups;
  deletion fails while active tasks remain and preserves the group on terminal
  task history. To-dos are deliberately non-temporal:
  schedules, deadlines, durations, all-day state, and recurrence belong to the
  calendar, and calendar events and personal to-dos deliberately have no direct
  relationship. New and existing tasks can be
  placed at an exact 1-based manual sort position, including position 1.
  `todo_add` accepts an exact active contact ID and atomically creates the task
  with that optional contact connection in the same native call; an existing
  task's connection is set or cleared through `todo_update`.
  `todo_update` applies one through 500 independently identified changes in one
  atomic call, using the same array schema for a singular update.
- `calendar_event_search`, `calendar_event_list`, `calendar_event_add`,
  `calendar_event_update`, `calendar_event_recurrence_set`,
  `calendar_routine_list`,
  `calendar_routine_add`, `calendar_routine_update`, and
  `calendar_routine_generate` provide the native model-facing calendar
  path. Event records retain exact `calendar_events` column names and tool-owned
  field descriptions, while range reads identify expanded recurrence and birthday
  instances as computed occurrences. All-day scheduling is explicit and
  recurrence is supplied as structured concepts rather than raw RRULE. The
  product-facing event states are Active and Archived; iCalendar status values
  remain an internal storage and interoperability detail. Search matches every
  supplied term across stored event titles, descriptions, and locations, with
  archived events available only when requested. Calendar routines generate
  concrete events for bounded date ranges and never generate to-dos. A saved event can
  create one standardized invitation email draft addressed to active contacts
  through the configured JMAP mail account. This action creates a draft only:
  it never sends the message, writes to a remote calendar, or changes the local
  calendar's authority. Every displayed agenda event also has a phone-friendly
  copy action for sharing its saved details through another app.
- `tracker_create`, `journal_add`, `journal_import`, `journal_list`, `journal_update`,
  `journal_group_rename`, `tracker_list`, and `tracker_update`
  provide the native grouped personal-journal path. Each entry keeps a number,
  natural-language text, or both; entries with neither are rejected. Each tracker
  owns the one canonical unit shared by its numeric
  series; entries do not duplicate it. Trackers can be created atomically
  without fabricating an initial journal entry. Exact-ID corrections update an original entry without
  creating a duplicate. Bounded imports use generic source and external IDs for
  safe replay without source-specific application code.
  The React Journal screen's **Add tracker** action opens a tracker editor for
  the name, canonical unit, and existing or new group; saving creates the
  tracker without inventing an initial observation. **Add entry** records an
  observation against an existing tracker or creates its tracker and group in
  the same native journal operation. Each tracker chart keeps latest value,
  change, current and longest distinct-local-day logging streaks, days logged,
  and the selected-range daily average in one summary row. Each tracker puts a
  tracker-scoped **Add entry** action at the right of its graph header, with no
  separate page-level entry action. Chart points expose their
  exact date, value, and entry text through hover, keyboard focus, or touch.
- `contact_file_import` parses a complete attached CSV or vCard/VCF directly,
  importing up to 10,000 contacts in one transaction without asking the model
  to reproduce every row. The model maps CSV headers from a bounded preview;
  the application processes the full verified file. `contact_import` remains
  available for up to 200 contacts supplied as structured data without a file.
  Stable source IDs make replays idempotent, and each contact can retain multiple
  methods, notes, and reusable overlapping tags. A contact has at most one primary
  method of each kind. Contact editors group methods by kind and put that kind's
  primary method first. `contact_duplicate_list` gives
  the model the same candidate groups shown by the Contacts review UI. Exact
  normalized names are candidates directly; different full names require both
  a shared normalized name word and an exact email or phone. Partial-name
  candidates remain review-only. Select contacts with their row checkboxes,
  then open **Bulk actions** to add a tag or permanently delete the selection.
  Existing contacts' postal addresses can be explicitly added or replaced in
  place with `contact_address_update`, including retaining multiple labeled
  addresses on one contact. It version-checks the selected contacts, preserves
  unrelated details, rejects normalized duplicates and ambiguous add-versus-
  replace intent, and never creates a contact record. Tags
  can be renamed across all assigned contacts from either the UI or the
  `contact_tag_rename` agent tool; an existing destination tag is merged safely.
  `contact_lookup_batch` resolves up to 500 names at once and
  `contact_tag_add_batch` applies one tag to as many as 10,000 contacts in one
  atomic, replay-safe call rather than consuming one model tool call per row.
  `contact_merge` atomically applies one through 100 AI-reviewed merge groups
  through the same bounded array, combining contact details while retaining
  source records as logically deleted inactive history. Compact duplicate pages let one agent request review and
  resolve hundreds of groups without spending one tool call per merge.
  `contact_dedupe_clear` handles up to 500 conservative source-aware groups per
  call when names match and exact email or phone evidence connects records from
  distinct imports; ambiguous groups remain queued for AI judgment.
- `profile_fact_list`, `profile_fact_set`, and `profile_fact_delete` manage the
  durable user facts selected as relevant to each first model request.
- `database_schema`, paginated `database_read`, and bounded
  `database_aggregate` are a small read-only core
  capability available on every model request, including access to the native
  activity ledger. `database_write` is a separately routed capability, so broad
  database mutation authority is not sent merely to permit inspection. Ledger
  and schema tables remain protected from model writes. Explicit schema inspection
  returns live MariaDB table and column comments. Aggregate reads accept only
  validated equality filters and declared value/presence dimensions; they never
  accept raw SQL and report whether the returned buckets are exhaustive.
- `tool_receipt_list` and `tool_receipt_read` expose bounded, paginated access
  to exact historical call/result receipts. Tool results larger than
  `SLAYER_MAX_INLINE_TOOL_RESULT_CHARACTERS` remain whole in MariaDB while the
  live model exchange receives a first chunk and receipt cursor. The model can
  retrieve additional chunks without repeating the original read or write.
- `history_recent`, `history_search`, and `history_range` read the
  application-owned exchange history. Date-range retrieval returns paired
  requests and responses, supports relative local periods through explicit UTC
  boundaries, and can apply a topical term filter across both sides of each
  exchange in the same lookup.
- `global_search` performs read-only discovery across selected native domain
  providers. It returns the same normalized hits available to the direct user
  Search screen and reports
  each provider's actual matching mode, capabilities, completeness, warnings,
  and errors. History and file discovery use MariaDB FULLTEXT indexes with
  bounded contextual snippets and deterministic fallbacks for short tokens,
  stopwords, accents, phrases, and proximity. Existing domain search tools
  retain their schemas and native result shapes. Exact literal or RE2 search
  inside one verified file remains the specialized `file_text_search` path.
- `email_account_list`, `email_mailbox_list`, `email_identity_list`,
  `email_search`, `email_get`, `email_thread_get`, `email_changes`,
  `email_update`, `email_bulk_update`, `email_cleanup_preview`,
  `email_cleanup_apply`, `email_cleanup_receipt_list`, `email_draft_create`, `email_send`,
  `email_submission_get`, and `email_attachment_get` provide a native JMAP mail
  path. Compact searches keep Inbox triage bounded. Structured searches can
  resolve unique mailbox names and query Message-ID or other bounded headers;
  one bounded AND/OR/NOT filter group accepts multi-value predicates so address,
  phrase, and keyword alternatives remain one user-level read instead of one
  model tool call per value. Searches internally page up to 500 results, expose
  literal completion and continuation state, and offer a lean list projection
  when previews and mailbox metadata are unnecessary. Continuations can pin the
  prior JMAP query state and fail visibly if the live result set changed.
  Message-ID candidates are verified against the exact parsed header and report
  ambiguity instead of silently selecting one message. Cleanup previews retain an
  exact candidate set for 30 minutes; applying one uses its Email state token to
  reject stale writes and moves the reviewed set to Trash or Archive in one
  recoverable operation. Reads go to the live mail store rather than a database
  cache. Draft creation never implies delivery; `email_send` is a separate
  externally effective operation and moves successful submissions from Drafts
  to Sent. Durable cleanup receipts reconstruct exact affected messages from
  successful tool calls even when the original final response was interrupted
  or incomplete.

## JMAP email

Agent Slayer discovers a standard JMAP Session resource at startup and only
registers email tools after authenticated discovery confirms both core and mail
capabilities. Set these values in `.env`:

```text
SLAYER_JMAP_SESSION_URL=https://api.fastmail.com/jmap/session
SLAYER_JMAP_ACCESS_TOKEN=<JMAP API token>
SLAYER_JMAP_REQUIRED=false
```

Fastmail API tokens are created under **Settings → Privacy & Security → Manage
API tokens**. Other conforming providers may use a different session URL. Set
`SLAYER_JMAP_ACCOUNT_ID` only when the session exposes multiple accounts and
the advertised primary mail account is not the intended one. The token remains
server-side and is excluded from health, traces, tool schemas, and tool results.
If JMAP is unavailable, its email tools are absent while unrelated capabilities
and core health remain available. `SLAYER_JMAP_REQUIRED` is a status marker and
does not change that isolation.

JMAP is the email authority: mailbox membership, keywords, threads, message
bodies, attachment blobs, identities, and submission state are read live.
`email_changes` exposes standard state-token pagination for efficient future
mirroring without making a local cache authoritative. Email does not use the MCP
configuration; the named local tool function performs each JMAP request and
returns its result to the same model exchange.

`config/profile-fact-questions.json` is the versioned catalog of standard
secretary question families. It defines a broad repeatable fact type, the exact
question, when it becomes relevant, and matching keyphrases. A deterministic
pre-model filter supplies at most three relevant types and all active rows of
those types. Each row has a stable ID and self-contained natural-language text
identifying its person or item. The model replaces an exact row by ID when that
same real-world fact changes, or adds another row for a different person or
item. No extra model call is made, and no profile section is sent when no
standard type is relevant. Answers live only in MariaDB; the repository contains
no user's profile values.

Remote MCP tools are discovered by Agent Slayer from
`config/mcp-servers.json` at process startup and rediscovered from every enabled,
authorized MCP when the web client's **Account → Access → Refresh tools** action
is used. Added, removed, and changed tool schemas replace that provider's prior
registry entries. Their
exact discovered schemas are eligible for deterministic request selection
beside the local tools. Every
immediately callable schema is placed in the current model interaction; deferred
integration families appear first in the capability catalog and receive exact
schemas if the model requests them. The active model transport performs the
protocol translation. Provider-owned tools are not the application tool path.
Missing or failed integrations are visible in `/health`; they are never
silently represented as available.

An MCP can opt into application-managed artifact transfer by publishing
the versioned `agent-slayer/artifactUpload` metadata contract defined under
“Large artifacts across the Agent Slayer–MCP boundary” in
[`AGENT-TOOL-MANIFESTO.md`](AGENT-TOOL-MANIFESTO.md). Agent Slayer then exposes
one exact resumable file-upload function beside the provider's artifact consumer
tool. Selecting an artifact consumer deterministically makes that upload wrapper
callable. For JSON Lines, the dependency closure includes the general
`file_jsonl_create` materializer and the `file_jsonl_partition` tool when the
wrapper supports temporary parts. The upload wrapper includes `file_get` so
a follow-up can verify a saved file ID recovered from a receipt. Selecting
partitioning also includes `file_text_search` for reading individual records
from the saved source. The materializer validates a
bounded set of complete interaction-produced records against the provider's
authoritative per-record schema before atomically saving canonical JSON Lines.
Table transformations converge on the same generated-file storage path rather
than defining destination-specific serializers. Partitioning for a provider record
limit keeps the complete canonical file in the library and puts each generated
part in private server storage for up to 24 hours. The upload wrapper accepts a
temporary part handle or an existing file ID. The application prunes expired
temporary parts at startup and hourly, and callers can regenerate a missing
part from its canonical source without losing the provider's transfer offset
or import receipts. The application verifies local UTF-8 packaging, size, and
SHA-256 before sending raw chunks of no more than 1 MiB through the provider's
same-origin HTTP artifact endpoint with the same bearer authorization. It
resumes from the provider-confirmed byte offset and verifies the completed
provider artifact.
File contents never enter model context. Transfer does not infer or execute the
provider's domain workflow; the MCP consumer tool owns that later operation.
Required artifact routes or methods that contradict the advertised contract
are recorded as typed terminal failures. Agent Slayer does not let completion
repair retry that unchanged transfer, and it permits another attempt only after
a successful integration refresh rediscovers the provider tools.

An MCP may also return the versioned provider-download descriptor defined in
the same manifesto when a successful tool makes a provider-owned PDF,
model-readable image (JPEG, PNG, WebP, or GIF), UTF-8 CSV, or UTF-8 plain-text
file available.
Agent Slayer fetches it from the MCP origin with the integration's bearer token,
confirms every declared byte range, size, SHA-256, and media signature. It adds
a verified PDF or image at the configured detail to the next model call in
that execution. A verified CSV or text file is instead materialized as a new
native `files.file` working copy whose result carries both its Agent Slayer
reference and the provider source reference. Provider evidence identifiers are
never interpreted as native file IDs. Native table tools then process the exact
bytes without placing the file or its rows in model context. Tool expansion preserves
that Responses chain, so subsequent calls in the execution can continue reading
attached visual artifacts. Compact receipt evidence records the filename, media type, byte
count, digest, source, and transport ID as evidence that the artifact remains
available to the execution, but never records the bytes. A separate literal
`model.input.attachment` event is emitted only when the transport actually adds
the provider PDF or image to a model request; cached descriptor repetitions do
not claim another delivery. PDF and image bytes stay out of MCP JSON and
observability and live only in a bounded five-minute memory cache. CSV and text
bytes stay out of MCP JSON, model context, and observability and live in the
native file store as a source-qualified verified copy. The MCP remains the
authoritative provider source.

MCP integrations with an `oauth` block use the standard MCP authorization-code
flow with OAuth discovery, dynamic client registration, PKCE, and refresh
tokens. Set `SLAYER_PUBLIC_URL` to the origin where a browser can reach Agent
Slayer, start the service, then use that integration's **Connect** button in the
web client's provider-neutral **Integrations** manager. Each configured OAuth
integration has its own status, action, and callback:

```text
<SLAYER_PUBLIC_URL>/api/integrations/<server-name>/oauth/callback
```

OAuth client registrations and tokens are stored as mode `0600` files under
`~/.local/state/agent-slayer/mcp-oauth` by default. The directory is mode
`0700`. Set `SLAYER_MCP_OAUTH_ROOT` to override it.

**Disconnect** immediately closes the MCP client, removes that provider's tools
from the callable registry, and deletes Agent Slayer's local OAuth registration
and tokens. This is intentionally described as a local disconnect: it does not
claim that the remote provider revoked its own grant when no revocation endpoint
is available.

TLOM currently uses its separately issued `TLOM_ACCESS_TOKEN`. If its connection
fails, `/health` and the Integrations manager show the failure, but native and
other connected capabilities remain available. Requests that need TLOM cannot
call its tools until that connection succeeds; an explicitly spoken TLOM hat is
marked unavailable and is not silently redirected to local database tools.

## Database and schema changes

No database is committed. MariaDB is the application's only database engine.
`db/mariadb/0001-baseline.sql` is the schema-69 bootstrap for a fresh
installation. The migration runner applies schema 70 and subsequent versions
before the application starts. `npm run db:verify` checks the configured database's required
shape, schema version, ENUM values, required FULLTEXT indexes, and migration
integrity without
mutating data. Incremental changes are stacked newest-first in the single
`db/migrations.sql` ledger and applied oldest-first by `npm run db:migrate`.
`database_meta.schema_version` records the last completed migration, so an
already-applied block is skipped. See `db/MIGRATIONS.md` for the required
backup, downtime, verification, and recovery procedure.

Closed vocabularies are native MariaDB `ENUM` columns. `CHECK` constraints are
reserved for booleans, ranges, and rules involving more than one value.
JSON-shaped values use explicit `LONGTEXT`; MariaDB does not validate their JSON
syntax, and owning application boundaries serialize, parse, and validate them.
Do not use MariaDB's `JSON` alias, add `JSON_VALID` constraints, or ask MariaDB
to verify JSON syntax in read queries. SQL may extract known fields from
JSON-shaped text when useful, but JSON acceptance remains application-owned.
Application database sessions require a strict SQL mode so invalid enum input
fails instead of being coerced to MariaDB's special empty enum value.

`profile_facts` is the authoritative store for durable user facts. Multiple
active rows may share a broad type such as `vehicle`; their text identifies the
person or item. Replacement and deletion target one stable row ID and archive
that row so prior versions remain observable without entering future model
context. Do not seed personal facts in a tracked migration: populate each
deployment through the profile-fact tools.

Storage comments are maintained directly in the baseline and migration ledger.
Changes to model-visible field meaning also belong in the owning tool's input
or output schema. No deployment-time extraction, fingerprint, or comment sync
is needed. The standalone schema compiler remains in its separate repository.

### R2 file storage integration boundary

The file catalog keeps one person-owned row and stable `file_id` per file.
`storage_provider = 'local'` identifies a filesystem path in `storage_path`.
For R2, `storage_bucket` and `storage_path` are the bucket and object key.
`purged_at_utc` records intentional removal of the bytes while preserving
identity and references. Signed URLs are generated when needed.

Supply the four server variables from `.env.example` to enable R2 for new
durable files. The adapter uses the default R2 account endpoint, so use a
bucket without a jurisdiction restriction. Existing local records remain
readable alongside R2 records. Ordinary attachments and generated files may
use bounded inputs or local working files during validation and processing.
Authenticated downloads and media playback authorize the exact file through
the application, then fetch R2-backed bytes directly with a short-lived
private URL. Browser media players are free to seek by byte range. Bearer
clients resolve the playback URL before making a separate request without
Agent credentials. Older bearer clients retain the authenticated byte-stream
fallback. Local files and ephemeral generated media continue to be served by
the application.

In the Content Library, Agent Director offers direct uploads for MP4
recordings (up to 32 GiB) and WAV, MP3, or M4A audio (up to 4 GiB). Configure
the private bucket CORS policy to allow `PUT` from the exact Agent web origin
and allow the `Content-Type` header. The app encrypts and authenticates each
upload session, binds it to the owner and expected byte count, and expires it
after one day. Starting a media upload closes the dialog and shows progress
and pause or resume controls on the Director page while it stays open.
The browser retries and resumes the same file by part in the same tab.
Completion verifies every part and registers one file per upload.
Keep incomplete multipart upload expiration enabled in the bucket lifecycle
policy to clean up abandoned uploads.

After deploying this version, test a small upload and download before
backfilling. Run from the Agent checkout on the production server:

```sh
npm run files:backfill-r2
(umask 077; npm run files:backfill-r2 -- --apply > r2-backfill.log)
```

The first command checks the catalog and local paths without changing them.
The second copies existing local files and independently reads each R2 object
to verify SHA-256 before switching its existing file row. Save the apply
output to a private log so the original paths remain available for cleanup.
Rerunning skips rows already switched to R2. Both commands preserve local
copies. Once downloads from R2 are verified in the app, preview cleanup with
`npm run files:backfill-r2 -- --cleanup-from r2-backfill.log`. Add `--apply`
only when ready to delete the listed local copies. Cleanup checks that the
catalog still points at the verified R2 object, the local file still matches
it, and no file record still depends on the local path. These commands do not
apply schema migrations.

## Video

The Agent view can select one through eight completed interactions and start a
single video production. The normal Agent turn first creates a portable,
source-grounded script; `video_production_create` then atomically persists that
script and queues its linked `video_jobs` row. Script creation follows the
ordinary orientation, bounded-context, exact-tool-schema, and receipt rules.
The selection workflow opens as a temporary extension above the fixed request
composer rather than inside the chronological chat, keeping the newest
interactions visible while the user chooses sources.

The selected-interaction context contains each chosen user request and final
Agent response after a deterministic video-only projection removes machine
reference lines, legacy identity JSON, UUIDs, and unmistakably opaque long
identifiers. The stored request, response, and Agent context remain unchanged.
The creation tools ask the model only for the selected
request IDs, a concise title, and a one- or two-sentence description of the
conversation. The application then builds the portable script and external
generator prompt deterministically: a clear description that the video depicts
a user interacting with Time v3 Agent, an AI agent, followed by the projected
chronological conversation. Neither artifact includes trace events, processing,
tool activity, a production brief, or an intermediate scene plan.

A single-concurrency background worker prepares the production after the Agent
turn finishes. The 1080x1620 MP4 is one continuous chat showing the
video-projected request and response for each selected interaction; trace,
processing, activity, machine references, intros, outros, and explanatory
narration are omitted. Request scenes use the original saved recording when one
exists and the transcript required no machine-reference filtering; otherwise,
the projected request is spoken in a feminine voice with a stronger natural French accent. Agent
responses use a masculine, standard-American voice. Both generated roles use a
fast, loose, mischievous conversational delivery rather than an announcer,
tutorial, corporate-demo, audiobook, or sales-presentation tone. The default
cast is Shimmer for typed user dialogue and Verse for Agent responses. Both
generated roles are prompted for an extremely fast delivery with minimal dead
air and are played at 1.3x speed in the MP4. Each generated track is passed
through local faster-whisper for word timestamps, allowing the active word in
the visible request or response to highlight in sync with the speech. New chat
bubbles spring upward from below and briefly overshoot into place while the
existing conversation scrolls naturally above them. TTS input
preserves the visible dialogue verbatim after the documented video-only
projection.
Long generated speech is split into bounded provider calls and reassembled as
one WAV track. Dialogue is never silently ellipsized: a message over 20,000
characters or production over 60,000 fails with an explicit error before the
render begins.
Server-generated speech is explicitly disclosed as AI-generated in the
finished video. The Remotion composition is a
designed reproduction of the actual Agent chat bubbles—not a claim that the
product captured a screen recording.

Rendered bubbles use the live interface colors: user messages use `#6e7b61`,
Agent messages use `#4e5b43`, and both use white text. The active word uses a
white highlight instead of an unrelated accent color. Timed transcription words
are aligned to visible conversation tokens rather than assumed to have matching
token indexes. Long-message scrolling follows the spoken token against the
browser-measured text height so the active final line is not left partially
below the bubble viewport.

Video production remains a server/agent capability for retained workflows but
has no dedicated React navigation surface. Completed output files and content
items remain available through Files, Content Library, and their stable object
references. The Agent-callable `video_content_add` operation retains the same
idempotent application workflow: the content item owns the rendered file and
exact script, while the video job records the resulting content item.

The read-only `video_content_list` operation retrieves an exact active group's
numbered items in ascending sequence order, in pages of at most 20. It returns
bounded description and transcript excerpts together with source lengths and
truncation flags so the Agent can summarize a sequence without exposing an
unbounded library record to model context. Its `textFields` argument selects
description, transcript, or both; unselected long-text columns are not read.

Personal to-dos and content-library items have a many-to-many association in
`todo_content_join`. The owning `todo_content_link_set` operation adds or
removes one exact association, and `todo_list` returns each task's linked
content bindings without changing either parent record.

The **Things** screen is the durable home for physical possessions. Named
`physical_item_groups` organize authoritative `physical_items` records that
retain their own quantity, location, condition, lifecycle, identifying details,
description, and personal notes. Physical items remain distinct from work,
reference material, artifacts, and people. Four constrained many-to-many tables
connect them to exact personal to-dos, content-library items, durable files, and
contacts without copying or weakening those domains. The Things tools own item,
group, and link mutations; physical groups and items are first-class objects.
The compact read-only `object_relationship_edges` view indexes all four joins
plus physical-item group membership once in canonical direction; the shared
object network uses its forward or reverse key according to the reviewed
relationship-type contract.
The screen label is **Things**; database and object contracts use the narrower
term **physical item** so other first-class objects are not misclassified.

The Agent can also create a named content-library group with
`video_content_group_create`, rename that same stable group with
`video_content_group_rename`, explicitly enable or disable its automatic
numbering with `video_content_group_sequence_set`, then use its binding with `video_content_create`
to create as many as 50 ordinary content items in one atomic batch. Renaming
preserves the group identity, existing items, and sequence order. Each item
carries an explicit positive sequence or null, and array order never generates
numbering. URLs are optional metadata rather than import identities, and the
operation does not download media. This is a non-idempotent create operation:
successful batches must not be replayed.
These focused video-domain tools own content mutations, so generic database
writes cannot change content tables.

Content Library items have a medium of video, audio, image, or other. Set it in
**Edit details** to describe the item itself. For example, an audio source and
the video made from it are separate items with their own media.
Video and audio items can open in Director before they have an attached recording.
An item can use multiple reusable Library tags across groups. Users can edit
tags in the item editor and filter by tag and group together. Click a tag on a
Library item to filter by that tag. Tag names are normalized for reuse within
one account. The existing content batch update tool accepts specific tag
additions and removals. Use **Add tag** beside the tag filter to create a
reusable tag with an optional description. **Edit tag** opens the
selected tag when a tag filter is active.

The composer’s **Saved prompts** includes a starter **Find transcript
passages** prompt. It can use a Library match tag to search timed speech on
original recordings, with a source tag and group to narrow the search. Director
maps matches onto the recording clock and returns bounded excerpts with
preview links. The Agent can also use the `transcripts` scope in
`global_search` or the detailed `video_transcript_search` tool.

Video length comes from the primary recording when available. An item can
store a duration in milliseconds for external videos or override the
recording length. The Library filters short, medium, long, and unknown-length
videos. Medium starts at one minute and long starts at ten minutes by default.
**Adjust length cutoffs** stores the two boundaries in the browser.

Library groups store an explicit automatic-sequencing setting. Enabling it
assigns stable numbers to existing unnumbered items and makes later ordinary UI
saves without a number receive the next group-local value. Disabling it
preserves existing numbers and leaves later blank saves unnumbered. Supplying
an explicit number does not silently enable the group setting.

Rendering is deliberately outside the FIFO Agent request queue so a long MP4
does not block ordinary requests; interrupted `preparing` or `rendering` jobs
return to `queued` when the server starts.

Video production uses `SLAYER_VIDEO_OUTPUT_ROOT`, `SLAYER_TTS_MODEL`,
`SLAYER_TTS_AGENT_VOICE`, `SLAYER_TTS_AGENT_INSTRUCTIONS`,
`SLAYER_TTS_USER_VOICE`, `SLAYER_TTS_USER_INSTRUCTIONS`, and
`SLAYER_TTS_TIMEOUT_MS`. The legacy `SLAYER_TTS_VOICE` and
`SLAYER_TTS_INSTRUCTIONS` names remain Agent-role fallbacks.
`REMOTION_BROWSER_EXECUTABLE` may select an installed Chromium executable.
`OPENAI_API_KEY` is required when a queued production reaches narration.

### Content Library briefs, clips, and video review

Click the status badge on a Library item or to-do to preview the next status.
Choose **Save** beside the badge to apply the change. List filters and group
counts use the saved status. Library statuses cycle through Draft, Unlisted,
Published, Unused, and Obsolete, then return to Draft. Publishing to a video
host happens separately.

The Library can combine video length and saved video status with tag, group,
and text filters.

Edit tag changes the display name and brief. Renaming preserves the slug and
assignments, and the new name resolves to the same tag. The description column
stores a validated JSON brief as LONGTEXT. The fields are `description`,
`audience`, `hook_payoff_pairs`, `keywords`, and `search_guidance`. Each pair
contains a `hook` and a `payoff` intended to fulfill it. Existing plain text opens
as an overview in the tag editor. The Agent and web editor use the same store and stale-write check. Agent updates preserve omitted fields and
return the saved tags. All changes in an Agent tag batch commit together.
Library tags can be selected from the Agent’s `@` picker by label. A transcript
prompt can reference an exact tag with `@ID` or `[@ID]`.

In transcript discovery, a match tag supplies explicit keywords for lexical
retrieval and a brief for evaluation. A source tag restricts recordings. A
selected match tag with no searchable keywords reports that condition. Passage
ranges use aligned recording-clock milliseconds. A preview link carries the
content ID, recording file ID, and range and opens Director with unsaved In and
Out marks. **Play In to Out** pauses at Out. A start-only jump remains available
for evidence without an end. The Agent can narrow a follow-up search to the
same content ID and look after the hook's recording time. Coaching can cite a
full payoff, a partial payoff, or a useful hook with no payoff found. A
grounded pair can share one preview or carry separate links when far apart.
One suggestion can cite multiple matching tag briefs. These matches are
descriptive and previewing them leaves the recording's assignments intact.

In the original recording's timeline, **Promote child clip to Library with
sequence number** creates a draft in the same group using the current In and
Out points. Leave the sequence blank in an auto-numbered group or enter an
available number. **Add source links to description** accepts additional
preview links from the same recording. Those links open the original
timeline at their In and Out points. You can also paste links on their own
lines in the Library description editor.

**5. Improvement suggestions** follows **4. CPU analysis**. It reviews only
the video transcript.
The user can generate coaching in Director or copy a prompt with the transcript,
including any generated draft, for another AI. Review suggestions and preview
marks require no changes to the Library item's saved metadata.
**Edit title & description** stays visible in Director from the moment a
Library video item exists. The editor shows available suggestions beside the
current fields. Use the suggested title or append the suggested description,
then choose **Save content** to save the changes and close the editor. Reopen
the editor to use **Copy title** or **Copy description** on the saved text.

Under **1. Gather sources**, **Identify parent source** lets you link a
fresh upload to an existing Library video by searching or pasting a timed
preview link. The parent is optional and can be changed or removed.
Recording files, transcripts, and analysis stay with their own items.

### Clock Scenes

The Content Library shows **Clock Scenes Raw** to the authorized Clock Admin
account. Agent reads this group from Time V3 with `CLOCK_API_ADMIN_TOKEN`.
Open an export and choose **Create sequence** to add a numbered video draft to
**Clock Scenes**. Each draft keeps its Time V3 scene ID and a versioned 4:5
crop, part order, clock-card duration, and sky playback speed. Drag inside the
crop to move it, or use **Full frame (sky only)** for the entire view in the
original PNG's aspect ratio and dimensions. Odd PNG dimensions get one extra
pixel on the corresponding video edge for H.264 compatibility.
Cropped sequences use the social editor, including earlier saved edits. Sky playback
speed sets how long the full sweep plays. Changing it repositions the messages and
foreground reveal to fit the new duration. Two to four bottom messages appear over
the same gallery view. Before a message change, the text fades out for one frame,
disappears for one frame, and fades in for one frame. The new text reaches its
normal opacity on the frame nearest the change marker. Select any passage from
the complete Clock Strings text captured by Time V3, or write a message.
Font size, vertical position, and top or bottom alignment apply to all
messages. The text stays centered horizontally and uses one size that fits
every message. Top alignment keeps the first line at the chosen position.
Bottom alignment keeps the last line there.
At the end of a social cut, music fades for one second and the picture fades
to black during the last half second.
Earlier captures provide the location and Sun timing. They can be re-exported
from the updated Clock to capture its complete text.

The music picker lists Library audio with an attached recording. Uploading in
the sequence editor files it in **Source Audio**, an ordinary Library group.
Mark the recording in **Music marks**, drag a mark badge to adjust its timing, or import its JSON there. Use mark type IDs `chord`, `beat`, `start`, `middle`, and
`end` for chord changes, beats, and good excerpt anchors. The JSON uses
`{ "types": [{ "id": "chord", "name": "Chord change", "key": "l" }],
"marks": [{ "id": "chord-1", "type": "chord", "ms": 2400 }] }` with times
in milliseconds from the start of the uploaded audio. Save the marks before
aligning. Select a **Music cut anchor** and use **Place anchor at** to set it at
the start, end, or the current time of a message. **Align music and messages**
pins that placement and prefers chord changes for the remaining message cuts.
Each message time can be edited, and the saved render uses the exact excerpt and
message timing. Sky pulses adjust the animated fill in preview and render.
**Update sky pulse timing** applies changes from music marks without moving the
messages. The foreground reveal has its own range and fade amount.

Queue a saved revision from its editor or select up to 20 sequences from the
Library. Each sequence has its own RunPod job and render status. A successful
render registers an MP4 in Files, attaches it as an export, and
sets it as the Library item's primary video if the revision is still current.
Cropped exports use a 1080 × 1350 canvas.
Optional exports include the animated sky fill as an MP4, the SVG graphics
as a ProRes 4444 MOV with alpha, and the original unmodified PNG. Both video
layers use the saved sky timing and framing. Open the sequence editor to play its render or retry a failed revision.

Agent schema 91 and a CPU worker image built from this revision are required.
Follow the [database operator sequence](db/MIGRATIONS.md#production-operator-sequence)
and the [RunPod worker deployment instructions](#runpod-worker-deployment).
On the Agent host, confirm Time V3 serves the saved export through Clock Admin.
Then open **Clock Scenes Raw → Scene 1**, create a sequence, save and reopen
an edit, queue it on RunPod, and play the registered MP4 in the sequence editor.

### Agent Director storytelling

Choose **Open in Director** on a video or audio item to see **6. Storytelling**.
Audio items use the selected recording as the timeline for playback, music
marks, transcription, analysis, recorded-story drafts, and audio-matte video
exports. Content Library uses **Medium** for classification and groups and
tags for purpose.
A Library video can have a story without a source
recording. The item owns immutable script revisions. Rendering uses the saved
revision and attaches its MP4 and PNG cover to that same Library item. Full
renders and optional time-range renders have independent attempts. New
Director output settings default to 3:2 landscape. Existing explicit choices
keep their saved dimensions.

The account-scoped character, language, and channel registries keep stable
keys, names, aliases, descriptions, and icon references to Files. The Agent
can resolve a pasted list and create, edit, or archive up to 100 entries in a
native mutation batch. Director's **Cast draft** starts with an empty cast.
Use **Manage cast** to browse the character gallery, search by name, alias, or
key, and create or edit characters. Upload icons or link them from Files.
Use a square SVG or a 512 × 512 pixel image with a transparent background for
best results. SVG, PNG, JPEG, and WebP icons can be up to 20 MiB.
Choose **Use quoted text as the icon** for terminology or other characters
you want to show as text. The cast gallery marks this choice, and Director
keeps any linked image so you can switch back.
Use **Add a character** in the cast draft to search the active registry.
Each selection adds a removable tag, and the draft introduces characters in
the order they were added. Director asks for
missing character descriptions and icons during script review. Character
edits apply to the reusable registry. An explicit placeholder choice permits
rendering an incomplete cast. Use existing logo assets such as transparent
Devicon SVGs when available and retain uploaded icon assets in Files.

Every script scene uses `timestamp`, `X`, `M`, `Y`, `L`, and `C`. Timestamps
are nonnegative integer milliseconds from story start. Sender and receiver
keys come from the character registry, and language and channel keys come
from their respective registries. An optional `senderLabel` controls the
name displayed for a particular line, using the same character identity.
The channel and participants determine the
caption by default. Each line accepts a `caption` override. Opening and credits
use the same line structure. An optional evidence list records whether a line
was authored, observed, inferred, or hypothetical and can link to an attached
source file's own clock. Source timestamps and music timestamps retain their
original clocks independently of story cuts.

The chronology labels transcribed speech from the recording with the
**Spoken audio** channel (`C: "spoken_audio"`). Set `caption` to
`guitar-string-v2`, `guitar-string-v3`, or `rgb-pop` to play the original audio with timed words.
Choose **Narration 3 · Character Mentions** on a timed speech scene to play
its original audio range with the Narration 2 word highlight. Before saving
and rendering, review suggested name and alias matches, or select any spoken
phrase and link it to a character. The optional scene-level `mentions` array
stores the character key, exact visible phrase, and its UTF-16 start and
exclusive end offsets. It leaves `M` and the timed transcript intact.
At the phrase’s first word, its linked icon appears almost instantly.
When a character uses quoted text or has no image, the popup shows the
linked phrase in quotation marks. The popup holds for two seconds and fades
out over 650 ms. The cut leaves room for
the fade even if the last mention begins near the end of the source range.
Scenes with no confirmed links still use the timed word highlight.
For `credits-scrolling` (Landscape) or `credits-scrolling-portrait`, put
newline-separated `Role:Name` pairs in the scene's `M` field. The scene uses a single timestamp, and Director calculates
a reading duration when it sets the cuts.

Under **6. Storytelling**, **Generate and download chronology** builds a
portable JSON document from the current sources. **Regenerate and download chronology**
runs the same export again, including source edits made since the last run.
The timestamped sources in the selected recording range form the backbone.
While capturing the keyboard, type and submit a unique marker such as
`andaction01` or `andaction02` in each terminal, chat, or other source
you want to align. Director looks for markers in every imported chat.
The spaced form `andaction api-01` is also accepted. Plain `andaction`
works when it occurs once on the aligned keyboard track and once in the
imported source.
Director pairs the timestamped marker with the keyboard's Enter on the
recording clock. A Bash terminal export can put the timestamp on the line
after its prompt and command using `PS0='[$(date -u +%FT%T.%3NZ)]\n'`.
For chat and plain text, put the timestamp at the start of the message
line, for example `[10:03:45] You: andaction01`. Director accepts
ISO-style dates and times with an optional UTC offset, as well as times
of day with optional AM or PM. A matching marker in a chat without
timestamps places nearby messages by their order around the marker.

To add YouTube replay chat, use the **Chat transcripts** upload and select
the `.live_chat.json` export directly. Director uses the replay offsets
on the assumption that the master recording and YouTube replay start
together. Matching markers report the difference from the captured
keyboard Enter without shifting the replay times.

Director uses the marker's offset to place timestamped passages in the
backbone and leaves the markers out of the story. Untimed passages retain
their source order. Imported passages retain their original track and line
references. Without an unambiguous alignment, chat and terminal transcripts
use related backbone entries for placement, and their recording timestamps
stay blank. The script timestamps describe playback order and duration.

For an untimed transcript, choose the **Captured window group** during
upload or in **Review track**. Director groups a window's changing titles
by its process and window handle within the capture. Use **Title contains**
to restrict a group to titles containing a site, project, or path. The
picker previews matching recorded titles. Director prefers matching text
submitted with Enter in the selected window and matches Whisper wording
within its aligned focus intervals. Keyboard privacy exclusions apply to
those intervals. Matching text and explicit markers place nearby entries
in transcript order. Inferred replies retain blank recording timestamps.

The export preserves long messages and a continuous story timeline.
Open **Editing prompt** and select **Copy editing prompt** to copy the
reusable instructions. Give the editor the instructions and the chronology
JSON as separate inputs. The editor selects and highlights scenes in the
JSON while retaining their original timestamp and evidence references.
The default prompt keeps every Code Rain and Linux Terminal scene and asks
the editor to trim the surrounding discussion and highlight significant rows.
Prompt edits are reusable in the same browser. Paste the complete edited
document under **Import script** and select **Prepare script**. Edit messages,
highlights, and caption settings in the **Scene editor**. Source references
stay with their scenes. Captured words with recorded timing can be corrected
in the source transcript. Director assigns new playback times using the
caption styles, **Cut pacing** settings, and the durations of the selected
portions of original speech. The minimum cut time gives each caption a
baseline hold. Code Rain and Linux Terminal use the fast character rate for
ordinary rows and the slow rate for highlighted rows. Chat messages and
other message text use the slow rate. **Static reading** sets the words
per minute for interaction cards, opening titles, and credits. Choose **Slow throughout** on an
individual scrolling scene to use the slow rate for all its rows.
**Recalculate cut times** reapplies the settings to the current script.
Correct or redact source text before generating the chronology.
Save and preview the script before rendering. The runtime editor uses Director's
`m:ss.sss` time format. The eight-minute limit applies to the final runtime, including
adjustments for generated narration.

The chronology uses speaker labels and the imported Codex Markdown turn
structure to attribute chat. Collapsed tool activity stays in the imported
transcript. A chat track title can match a character name
or alias to identify generic assistant replies. Copied YouTube live chat
uses an existing character alias when it recognizes the handle. Other
handles share the **Livestream chatters** character and keep their handle
as the sender label. These scenes use the separate **Livestream chat** channel.
Check that channel under **Concurrent channels** to show the comments over
the main story. The checkboxes apply to Livestream Chat captions and
recognized comments from older scripts. Agent Response and other caption
styles follow the main timeline. Director keeps comments in script order and
distributes untimed trailing comments through the available playback.
Terminal output uses the transcript title as its sender
label and as the terminal window title in the render. Keyboard scenes use reconstructed
text chunks and match the active window against character names or aliases
when possible. The script references the timed keyboard entry for animation.

Put `⟦` and `⟧` around the important text directly inside the message
(`M`). For example, `⟦return total;⟧` emphasizes a code line. **Code Rain**
holds marked rows while the rest scrolls quickly. The same pair on a
recorded-speech line, as in `I checked the logs and ⟦found the cause⟧.`,
plays the marked words and still captions the whole passage. Other
captions use the marks for visual emphasis. The brackets are removed
before matching the transcript, synthesizing speech, or rendering.
The Verbose Chronology Script export doubles literal brackets (`⟦⟦` and `⟧⟧`) to preserve
them as source text.

Director processes Markdown before timing, previewing, and rendering caption
text. Captions show link labels, list contents, and code without their Markdown
delimiters. Code Rain and Linux Terminal preserve literal code and command
output, including punctuation and indentation inside Markdown fences. Highlight
positions and word or key timing follow the visible text while source text and
evidence remain available in the script.

Previously saved `highlights` and explicit `audioRanges` remain valid.
Explicit audio ranges override the default selection from inline marks.
An empty audio range list makes the passage silent. Without inline marks
or audio ranges, a recorded-speech line plays its full passage. The
optional `"highlight": true` still flags an entire beat for review.

With **Show an interaction card before each message**, the MP4 shows sender,
receiver, language, and channel before cutting to the message. A recorded
speech line can run the guitar string with the original audio and timed
transcript words. **Agent Response** reveals the full text in a rapid stream,
then reads the highlighted passages aloud if narration is enabled. New
chronologies use this caption for agent replies.
**Code Rain** uses real additions from an imported Git patch, such as the
output of `git log -p` for the recorded session. Colors are decorative.
**Human Typing · RGB** uses printable keys from the privacy-filtered keyboard
capture, compresses long gaps into the scene duration, and plays a synthesized
click when each word finishes. **Linux Terminal** stages the imported terminal
text in white on black. **Livestream Chat** sends comments from the right
edge across the screen.

Expand a **Source audio** lane to play and edit **Music marks**.
Select **Start marking** to enable shortcuts. Use Space to play or pause and
press the displayed key for each mark type. **Stop marking**, Escape, or
moving focus out of the marking controls turns off the shortcuts. Each tap
appears immediately on the timeline beneath playback. A tick shows the exact
position and nearby badges stack to keep their labels readable. Drag a badge to
move the mark. Click it to jump to its row in **Review marks**, where you can
edit or remove it.
One file-scoped `music_marks` text metadata track holds all
mark types for that audio file. It supports custom names and shortcuts,
timestamp editing, JSON download, and up to 10,000 marks. Good start point,
Good middle exclamation, and Good end point are available on every recording,
including existing sheets. Save the sheet before previewing
the script. A newly selected soundtrack defaults to **Repeat whole track**,
which restarts the song from the beginning whenever it ends. **Loop a
marked section** plays only the audio between two chosen marks. **Play once**
stops the music at the track's end. When the track duration is available,
Director and the renderer use the same loop duration for the audio and
repeated cut marks. Select and save the **Music track** in Storytelling
to use it as a soundtrack. Director displays the selected track beside
the render button and in render history. Cuts use the first mark up to 350 ms
after the planned boundary when there is room in the runtime. Cuts preserve
authored order, narration length, and the minimum reading and scrolling
times. Unused music marks stay
available for other cuts and scripts.

**Narration 1** shows whole phrases with white text and highlights the active
word using timed speech. A script line with `"caption": "narration-2"` uses
extruded Barlow lettering and the script's word highlight color. When spoken
narration is selected, the server
generates and transcribes it before staging the job. The final cut can move to
fit measured speech. The video discloses AI-generated narration. The RunPod
CPU worker receives the versioned `session.render-story` manifest and signed
URLs for its own inputs and outputs. The job records resolved scene settings,
the script and music mark revisions, and the rendered cut times. A completion
receipt identifies the MP4 and PNG with size and hash. The existing recording
caption and Agent-interface video tools retain their own render paths.

When the original recording's plan contains saved clip drafts, **Saved clip
drafts** also lists them for promotion to numbered Library items.

### Coding-session render worker

On a video card in Content Library, **Open in Director** opens the full-width
Agent Director page for that item. The page URL uses the content item's
primary key and loads its current group and sequence from the Library.
The page opens with the recording and its parallel timeline lanes. The
processing controls follow in order. Gather sources, extract crops and WAV
and match keyboard taps on the CPU, run Whisper and optional screen OCR on the GPU,
then run CPU audio analyses. Director uses one
keyboard capture and saves its alignment automatically when the two marked
tap sequences match unambiguously. Each stage has its own
controls and reuses the available sources. Short renders are under **Use in
video**. The timeline lists supported
streams even before sources are added and gives each available track its own
lane. Disclosures start collapsed. Use **Expand all** or **Collapse all** to
review media and its derived metadata together. Select the upload icon on a
missing source to open its upload dialog. **Source audio** also offers
**Choose from Files** to attach an existing audio file and reuse its music
marks. Text dialogs accept a file or
pasted text, with the source type set by the chosen lane. Empty face and
screen lanes allow upload or generation. The generate icon shows status,
and generation uses the processing stages below.

Expanded lanes contain their download and applicable upload, rename, and
delete controls. Recordings, video crops, and audio link to the item in
`content_files_join`. Deleting one from the checklist removes its attachment
to this item. The stored file and other items' links remain in Files. Removing
the master clock leaves the item ready for a new selection. The primary file
supplies the card's download, and earlier recording links survive replacement.

The `content_metadata_tracks` view exposes `p_content_metadata_tracks`.
Each track has an integer primary key and one owner, either a Library item
or a media file. When Director
imports UTF-8 TXT, LOG, JSON, JSONL, NDJSON, or pasted text up to 12 MiB, it
preserves the original text and filename in MariaDB. Text imports create
no Files row or R2 object. `track_json` is application-validated `LONGTEXT`
for corrections and source facts. The review UI loads a track's payload
on demand and can download the original text. The indexed search in
Director covers original text and the searchable projection of working
text and transcripts.
Audio transcripts expand under their audio files. **Text metadata** lists
**Keyboard capture**, **Chat transcripts**, **Terminal transcripts**, and
**Plain text** in that order. Chat and terminal lanes have their own upload
controls, accept files or pasted text, and show imported tracks by title.
The transcript's `track_json.focus` stores the keyboard track ID and
selected window. Group selections include the app, process ID, window
handle, display title, and optional case-insensitive title substring.
Existing app-and-title selections continue to match exactly. Editing
transcript text preserves either selection.
Select a track's title or pencil in the timeline to rename it. Renaming
preserves the source text and timing.

The Director plan is application-validated JSON text in
`content_items.director_json`. It stores selected tracks, keyboard
sync points, orientation, opening, credits, and the thumbnail hook. Sync
points map the keyboard's elapsed microseconds onto the recording clock.
Keyboard activity before the recording can have negative aligned times.
The plan stores placement and presentation separately from the track data.
Original plans can retain clip drafts without assigning sequence numbers.
Promotion saves the original file ID and one recording-clock range as
`clipOrigin` in the numbered item's Director JSON. Additional preview links
are editable text in the Library description. A saved draft is removed
from the original plan in the same transaction that creates the numbered item.
The `parent_content_id` stores one parent and exposes the relationship in
both directions in Network. In Director, a parent source lists its **Child
clips** under **Gather sources**. An independent video can become a parent
source or a child clip. A child can link to a different parent with or without
a range and retains its child role. A parent source can produce more children
and retains its role even when its last child is deleted or moved. The saved
Director plan records `isParentSource` when an existing link is removed so
the source's role survives an empty child list.

Expanded timeline lanes list the attached media's size and duration.
**Video sources** accepts separate face and screen MP4s in
addition to the main recording. Expand an attached video and use **Video
classification** to move it between Recording, Face video, and Screen capture
without uploading it again. Reclassifying the active recording as face or
screen clears the master clock so you can select or upload the intended recording.
**Master clock** selects which attached video
sets timeline zero, supplies the preview, and serves as the primary Library
download. The master recording is the reference for aligned timestamps.
Director uses the following timing units:

- Keyboard capture JSONL supplies `elapsedUs` on the capture's own clock.
  Session bounds, reconstructed text and activity ranges, privacy ranges,
  terminal submit times, and the `keyboardUs` side of sync anchors use that clock.
- The `sourceUs` side of sync anchors is on the master recording's clock.
  Tap matching converts audio peak timestamps from milliseconds. Keyboard
  alignment maps capture times onto this clock and can produce negative times.
  Keyboard evidence comes from the alignment. Speech and screen OCR evidence
  use milliseconds on their media clocks.
- Media durations and offsets, timed speech, and screen OCR use milliseconds
  in their own payloads. The browser converts these values for the shared
  microsecond timeline and converts to seconds for media playback. Frame
  stepping uses a microsecond increment to seek just past a frame boundary.

Field names use `Us` for microseconds and `Ms` for milliseconds where they
carry a unit suffix. Director displays both through the same timestamp
formatter. In the other videos' expanded lanes, **Starts at on master clock** records
where each file starts, including negative offsets for video that began earlier.
The Director plan stores these offsets and the roles of separately uploaded
videos. Extracted assets retain their relationship to the video that produced
them. The extraction video picker lists eligible MP4s attached to the item.
**Rename** updates the attached file's title in Files and uses that title in
the download link. Director shows the original filename below the link. An
audio upload adds a separate source. Director reads the media header in the
browser when a stored duration is unavailable.
For an existing linked keyboard log, Director reads the capture markers
from the stored file and saves the measured duration on its file record.
The keyboard log stays downloadable from Sources.

Director reconstructs timed keyboard text entries on the Agent server when
importing a capture or saving its edited event JSON. Older linked captures
can run the same extraction from **CPU extraction and keyboard sync**. Each entry uses the keyboard
clock and includes its window, available pasted text, and any unresolved
edits. Reconstruction assumes a US keyboard layout because the capture does
not record layout or field contents. The original JSONL stays intact.
Under **Gather sources → Keyboard capture → Review track**, search the
reconstructed text, edit the entry in place, and choose **Save text**.
Corrections appear in the next chronology, the working keyboard transcript
download, and typing captions.
Working event edits are stored as a JSON array in `track_json.events`,
alongside the derived `textEntries`. RunPod is used for media processing.
For recognized terminal windows, `terminalHistory` records Up and Down
navigation and the timestamp of a subsequent Enter when present. These
are keyboard-clock anchors for matching a pasted terminal transcript.

In a keyboard track's review, **Keyboard transcript exclusions** can hide
typing from WhatsApp and Google Messages, any selected captured window, or
a range on the keyboard clock. Exclusions apply to reconstruction, keyboard
search, transcript JSON downloads, and keyboard evidence used for placement.
The original capture remains available for deliberate review and correction.
An exclusion does not change the original audio or video.

The **Metadata extraction** pass takes an MP4 video source up to 32 GiB
from R2. **Extract crop 1** lets you draw a rectangle on a local or R2
preview. **Extract crop 2** adds a second rectangle on the same preview.
Enter a title for each crop before running the pass, or use **Crop 1**
and **Crop 2**. The titles appear in Files and the extraction results.
Each crop is a silent H.264 MP4 at its selected pixel dimensions. Both
use the existing `face_crop` file role, and the second crop is classified as
a screen source for OCR. Activity detection can scan both crops.
**Extract audio as a separate WAV** saves
one 16 kHz mono derivative, either by itself or with the video outputs.
The RunPod worker downloads the source once, saves the chosen assets in
Files, and records their source offsets and durations.
The run controls show which checked operations already have saved results for
the selected source and ask for confirmation before repeating them.

**Normalize audio loudness** is selected by default when extracting audio.
For spoken recordings, the worker uses gated integrated loudness to choose
one gain toward −16 LUFS, with a maximum boost of 18 dB. A peak limiter
protects against clipping after the gain is applied. Gating ignores quiet
blocks, and the measurement includes other audible material in the mix.
Director reports the measured loudness and gain, or 0 dB gain if the track
has no measurable loudness. Normalization preserves the WAV timing and
applies to the derivative.

**Run CPU analysis** runs the checked audio analyzers across the full main
video or an attached audio file. In an audio-only item, Director opens the
attached audio in the timeline player. Use **Audio analysis source** to
choose a file when several are attached. Stage 4 accepts MP3, WAV, and M4A
uploads directly. FFmpeg, SciPy, librosa, and Chromium AnalyserNode are
selected by default. Saved measurements are marked **Saved** and skipped
in later runs. The worker reuses the saved normalized WAV from extraction
or an earlier analysis when available, or decodes and normalizes the source
on demand.
The selected analyzers upload their JSON measurements to
temporary R2 keys with a size and hash receipt. Director verifies the
uploads, commits the original text in time-indexed chunks on the source
file's metadata, then removes the staging objects. Only the WAV gets a
Files entry. The analyzers share a 64 ms grid on the recording clock.
Search metadata tracks by analyzer or measurement name, compare the
nearest frame at the playhead, or download the full original JSON.
Expand **Audio metrics playback** below the timeline tracks to watch each
saved measurement scroll through the last ten seconds. The lanes show
current values, units, and explanations as the main video, source audio, or analyzed WAV
plays. Saved harmony adds pitch-class, note-frequency, and spectral-peak
heatmaps, plus estimated chords. Director reads short windows of saved
measurements as you play or seek.
Completed analysis is reusable for the same recording. For older jobs,
**Move analysis files to metadata** verifies and imports their existing
JSON before retiring those Files entries and removing the R2 copies.

**Analyze short harmony** under **4. CPU analysis**
is optional and starts unchecked. It analyzes the selected source when it
is one second to eight minutes long. The worker reads its audio and measures
the 12 pitch classes, 88 constant-Q bands from A0 through C8, up to eight
spectral peaks in Hz per frame, and RMS level.
Frame timestamps use the recording clock. Director estimates a consistent
tuning offset from spectral peaks and centers the note bins on that offset.
The JSON preserves the effective
A4 reference, and spectral peaks retain their measured frequencies. Director reduces
the shared pitch-class floor in dense mixes and favors continuity where local
chord matches are close. The chord spans include their template similarity
scores and mark close or weak matches as tentative. Use **Refresh harmony
for 88 keys** in stage 4 to reanalyze an earlier 252-bin source.
The keyboard waterfall shows the applied tuning or concert-pitch fallback
below the keys. Its lowest, highest, and peak readouts mark their keys as
playback advances. Set separate dB thresholds for the lowest and highest
notes, and use trailing dB averages of up to one second for each readout and
for the waterfall. Playback controls work directly on saved measurements.
In Director, inspect a frame at the
playhead or seek to an estimated chord. Download the original JSON for
all time samples and the frequency grid. Director saves the results as
searchable recording metadata and removes the temporary R2 uploads
after committing. This analysis can run independently of speech analysis
and video generation.

**Run GPU pass** submits Whisper and Screen OCR as separate jobs on the GPU
endpoint. Whisper is selected by default when needed. Screen OCR starts
unchecked. Only selected jobs require their source files. Director
marks saved transcripts and screen text by source and skips them in the GPU
pass. The pass shows job status and the queue delay and execution time reported by RunPod.
Use the timeline tracks to review or download the results.

**Whisper audio transcription** runs multilingual Whisper `large-v3` in FP16
on the GPU RunPod endpoint. Director defaults to extracted audio from the
current recording when available. The GPU worker loads the model from the
RunPod cache or downloads it on first use. Crop and audio extraction, video
activity detection, and keyboard sync use the CPU endpoint in the Director UI.
The combined extraction and transcription API remains available for existing
callers that run the two operations in one GPU job.
The versioned transcript JSON contains the full text,
ordered segments, each word's start
and end in milliseconds on the audio playback timeline, and word
probabilities. The audio duration includes leading and trailing silence.
For audio extracted by Director, the JSON also identifies the original
recording and the audio track's start offset in that recording. Agent verifies
the worker's staged output and stores it as a track owned by the audio file.
On success it removes the temporary R2 output and receipt. Review can play
a segment excerpt and correct words without changing their source timings
or confidence scores. Earlier transcript files remain in Files, and the
job continues when you leave Director. Add an active `user_vocabulary`
profile fact with a comma- or newline-separated list of words and phrases
to reuse those spellings across devices. Director also accepts additional
spellings saved in the browser. The transcription job sends up to 40 terms
and 500 characters to Whisper, with the browser's additions first.
Terms enter the profile through explicit profile-fact edits.
Review can jump to the next passage containing a word below 65% confidence.

**Recognize screen text on GPU** runs on an uploaded or extracted screen video.
The GPU worker samples twice per second, lets
changes settle briefly, and sends batches of selected frames to
PaddleOCR's PP-OCRv6 Small detector and recognizer. Saved keyboard alignment
also lets it keep a sampled frame just before a window loses focus.
Under **Screen OCR options**, **Refresh screen text using keyboard timing** reuses the current results
when the focus hints match the latest OCR run. Stable or repeated
recognized text is deduplicated. Each snapshot records the original
recording time, text, crop-relative bounding boxes, and OCR confidence.
Review the snapshots in Director, search the recognized text, or download
the original JSON Lines. Director maps the snapshots to the selected master
clock for alignment when the screen video's offset is known. Screen text is
available as alignment evidence and is excluded from production track selection.
Director commits text to metadata before
removing the temporary R2 uploads. Crop extraction still uses the
standard CPU worker when selected by itself.

**Detect video activity** in the first CPU pass compares downscaled frames
twice per second and records spans of at least five seconds with little visual
change. The default pass scans each attached source video. When it creates
face or screen crops, the same job scans the full recording and the new local
crop files. To scan a single attached video or a drawn region, select it
for an activity-only run. Each report uses its video's own clock.
Director validates and saves the reports with their jobs. Each video lane shows its own latest scan,
mapped onto the master clock when the video's offset is known. Change the minimum review duration from its default of
60 seconds or seek to a range without another RunPod job.

**Synchronize keyboard capture** uses the first available keyboard capture
and is enabled by default when one is attached. It uses the Space key-downs between matching
`sync_start` and `sync_end` records. One marked Space tap is enough to set
the clock offset when its audio match is clear. Two ordered end anchors
also correct clock drift, and additional marked sequences can check that fit.
Older captures use inferred tap patterns for review. RunPod searches the
full audio for a lone marked sequence and the first and last three minutes
for separate end anchors. Tap matching
can run on its own or share the RunPod job with media extraction. It uses
the locally generated WAV before the worker uploads the extracted files.
Otherwise it uses the attached
audio aligned to the main source video, with a picker if multiple aligned
files are available, or the embedded audio if there is no aligned file.
The Agent server checks the returned matches and saves the recording-clock
alignment from the usable marked matches. If it finds no confident match,
Director keeps the capture available and reports that it could not save an
automatic alignment. Successful alignment feeds the chronology backbone and
OCR focus hints.

The timeline shows media
coverage and track activity, with short extensions outside the recording
for aligned activity. Click a lane to seek, or drag across a lane to zoom
all lanes to that time range. Director displays timestamps as `M:SS.mmm`,
including a leading minus for times before zero, such as `-0:01.250`.
Open **Playback shortcuts** or focus the main
video, the ruler, or a track bar to enable Director's playback keys. The
indicator shows when the shortcuts are active. Frame stepping reads MP4 sample timing
through bounded byte ranges on the existing authenticated preview route.
The **In** and **Out** fields in **Time range** accept total minutes and
seconds or plain seconds. For example, `70:00` becomes `70:00.000` and
`110.1` becomes `1:50.100`. With playback shortcuts active, press
**I** or **O** to set that point at the playhead. **Go to In point** and
**Go to Out point** seek to the marked times. **Show range** fits the
timeline to the marked segment. **Full recording** restores the full view.
Select **Text beside video** to review a source next to the
recording. **Search all text sources** finds case-insensitive whole-word
matches in speech, reconstructed keyboard text, chat and terminal transcripts,
plain text, and screen OCR. Opening a match selects its source beside the
video and seeks when a recording time is available.
With **Follow playback** enabled, aligned sources highlight the current text.
Reconstructed keyboard text appears at the recorded keystrokes and replays
supported edits and pastes. Saved text corrections use the entry's estimated
character timing. Search uses the working text and its privacy exclusions.
YouTube replay chat uses replay offsets. Other imported timestamps follow
playback when matching keyboard sync markers place them on the master clock.
Under **CPU analysis**, **Speech transcript** follows
the original recording and highlights the timed word during playback. Review
passages follow the working sentence punctuation across Whisper segments.
**Find in transcript** highlights whole-word matches in the corrected speech.
Move between matches to seek to the word or to the passage if word timing is unavailable.
Select a word to pause at its recording time and edit it. Clicking outside
the editor saves the correction. **Include next word** lets you save up to
five neighboring word corrections together. Clear a field
to remove the word or enter two words to split it. Split parts share the
original interval, with estimated boundaries. Director keeps the original
words, timings, and confidence scores and shows punctuation from the source
transcript when it can match it to the timed words. Expand the speech track
under **Gather sources** to find **Delete transcript**. It removes the track
and its saved edits from every item using it. Its source audio stays in the
Library.

**Punctuate transcript** under **CPU analysis**
uses the configured AI model to punctuate the selected speech transcript.
It runs separately from the CPU and GPU passes and can continue while you
leave Director. Set **In** and **Out** and choose **Punctuate In/Out range**
to repair a specific passage, including after a completed full pass. The model
sees up to 240 words or 8,000 transcript characters per batch, with neighboring
text for context. Each batch has a two-minute model deadline.
The model specifies leading punctuation, trailing punctuation, and initial
capitalization by word position. Director applies those changes to the existing
words, preserving their spelling and order. It saves accepted edits directly
to the same track, preserving original Whisper text and word timings, and
updates search and subsequent caption renders. Transcript review, caption text,
and the searchable text projection use those same working words. Director
retries malformed or truncated responses for longer passages in smaller pieces
and keeps previous text where it cannot apply an edit. The saved report shows how many words
changed and how many passages kept their previous text. **Punctuation
diagnostics** shows the model request count and the first skipped passages
with their recording times and reasons. A completed full pass
fills the current Library item's **Transcript** field if that field is null.
**Download transcript text** exports the working text after punctuation and
manual corrections. Choose **Punctuate transcript again** to run another full
pass on the same revision.

Under **7. Generate short clips**, choose **Generate captions** or the planned
**Livestream highlight reel**, which will use the whole current video.
Speech caption styles render a ProRes 4444 MOV layer with alpha and normalized
recording audio over the chosen range. Place the MOV above the matching
footage at the start of that range. **Render size** applies to all caption
styles and the separate credits output. Storytelling has the same control for
full and time-range MP4 exports. Choose 1080p, 720p, or 420p under either the
Portrait (2:3) or Landscape (3:2) group. The resolution sets the short edge.
A failed render shows the available
worker diagnostic, including the stage and progress when reported by Remotion,
and the RunPod job ID.
The dropdown also lists styles that use
the Storytelling scene editor. **Narration 1** shows a whole
phrase in white and highlights the active word in teal. **Narration 2** uses
extruded Barlow Semi Condensed ExtraBold and an adjustable **Word highlight
color**. **Narration 3 · Character Mentions** uses that word highlight and
adds cast popups in the selected range. Set **In** and **Out** and choose a
timed speech transcript. **Clip cast** automatically lists unique characters
matched by name or alias, with a mention count and a jump to the first mention.
Use **Match characters again** to search the same range with the latest cast
and aliases while keeping any links you manually changed or removed.
Use **Review character links** to correct a match or link any spoken phrase.
Each linked character appears at the first word of its mention. Popups stop
at Out, and the MOV uses the audio aligned to the selected transcript.
Director can match and render this style with a timed transcript before the
four CPU audio measurements are available. **Cartoonish First Pass** shows
each timed word near the bottom of the frame. **Spinning Guitar String of
Communication v1** sends the colored words onto a visible string at the
lower left, then recedes toward the upper right. **v2** sweeps a rainbow
across the letters of each entering word. The white words turn their
baselines along the 3D path and recede in single file. Speech drives the
twists and pulses in their letter surfaces, and particles break away as
the letters recede. The words also roll slowly around the line. For v2,
**Guitar string font size** scales words on the line from 50% to 150%.
**Guitar string word spacing** defaults to **Fixed distance**, which holds
even intervals through pauses. **By speech timing** spaces words using the
original gaps between spoken words. **RGB Pop** keeps v2's rainbow entrance
and gives the letters thicker beveled sides and more visible rotation. Each
word fades as it leaves the foreground. **v3** uses deep, beveled RGB letters
that face the viewer and snap into place in the lower foreground.
As the words join the drifting 3D line
behind them, they grow and turn white with a thin black edge. They stay fully
visible until they reach the end of the string, including during pauses.
The font-size control's 100% setting uses letters 2.5 times the previous v3
trail size. Above the speech threshold, dark ripples cross the white letters
and throw off larger fragments. Both ends roam across the frame independently
of speech, with the origin near the viewer and the destination farther back.
The same spacing controls apply to v3.

**Human Typing · RGB** renders a silent ProRes 4444 MOV layer from the
synchronized keyboard capture. With the keyboard capture selected under
**Text beside video**, choose **Set up typing caption**, or select the style
under **7. Generate short clips**. Set **In** and **Out** and choose
**Render outputs**. The caption starts on the selected range's clock and
replays reconstructed inserts and deletions at their recorded times.
It uses the working text, including saved text corrections and keyboard
transcript exclusions. The beveled keycap depresses and rebounds as events
arrive. A speech transcript and audio measurements are optional for this
export. Add the source video under **Outputs** to render a matching MP4.

**Credits Scrolling Landscape** aligns roles and names across a narrow gap
and centers both sides vertically when either wraps.
**Credits Scrolling Portrait** centers the role above its larger name, with
more space between pairs. Both export white lettering on a transparent,
silent MOV. Enter one plain-text `Role:Name` pair per line in **Credits**.
Several pairs are visible when playback starts.
On a Library item with a recording, use **Render credits clip** below
**Outputs** to make a separate MOV with a duration based on the text.
It can run without a speech transcript or audio analysis. The clip
appears as **Download credits MOV** when ready. To set a custom duration,
select a credits style in the main **Caption style** dropdown, set **In**
and **Out**, and use **Render outputs**.
The API sends this plain text as `creditsText`. Speech caption jobs send
timed `captions` entries with `text`, `startMs`, and `endMs`.

Director verifies the caption dimensions against the selected render size.
Scale the caption layer in your editor for higher-resolution footage.
Matching MP4 clips use the source orientation and dimensions, rounding odd
dimensions up to even pixels. The planned livestream highlight reel will
also use the saved orientation.
**Outputs** lists the caption MOV automatically when **Generate captions**
is selected. **Add an output** selects attached video and audio files to
cut into matching MP4 and WAV files using their recording clock offsets.
The files must cover the chosen range. The render's download links appear
together after the worker verifies and uploads all files. Metadata track
exports are planned.
**Save output settings** stores that list, the orientation, and production text
on the Library item. **Render outputs** submits the available caption render.

For speech captions, save all four audio measurements and choose a speech
transcript aligned to that recording. With both **In** and **Out** unset,
Director uses the whole recording if it runs from 1 second to 8 minutes.
Set both points to render a timeline segment within the same duration limits.
Director sends the corrected timed words
and the saved audio measurements for the range. The CPU RunPod worker
renders the extruded words on a transparent canvas and adds the aligned
normalized audio without re-encoding the ProRes stream. The worker verifies
the video alpha and audio streams before uploading. Director records the
analysis job, source range, and transcript revision, then links the MOV and
matching clips to the same Library item as exports. Download attached exports
under **Generated downloads** at the bottom of **7. Generate short clips**. Full-length
crops and extracted audio remain in the parallel source timeline for alignment.

See [RunPod worker deployment](#runpod-worker-deployment) for the publish
command. Remote frame previews use `GET` from the Agent web origin in the
bucket's CORS rule, alongside upload `PUT`, with `Range` and `Content-Type` allowed.

Choose **Audio-reactive matte** under **7. Generate short clips** to export
a grayscale MP4 for Premiere's **Matte Luma** mode. The MP4 embeds
synchronized audio from the current timeline source, including audio-only
uploads. Each mapping has its own **Pattern** menu with **Whole screen**,
**Vertical gradient**, **Radial ripple**, **Flame**, and **Piano key stripes**.
Choose the metric, the property it controls, the response speed, and the
amount. Mappings on the same pattern drive one shared effect. When they
share a property, Director blends them by amount. Different patterns and
each piano stripe mapping export as separate synchronized files. Try Bass
driving flame height with Onset strength driving core
width. Flame produces synchronized **Body** and **Core** files from the same
motion, so each region can reveal a different treatment in Premiere.
**Piano key stripes** uses a harmony analysis covering the export range.
If a full-recording analysis ends within 64 ms of the source endpoint,
Director holds the last stripe values through that small gap and exports
the full source duration.
Choose **Note-frequency energy (CQT)** for one full-height stripe per key
in a selected note range. Black and white use the same dB scale across all
keys. Choose **Pitch-class energy** for twelve fixed stripes from C through
B on the saved relative energy scale. The stripe response can follow
measurements directly, use an attack and release, or average over a short
trailing window. Director labels the stripe order in the setup and MP4
preview.
Director uses the render size and the marked In/Out range, or the full
source for a duration between one second and eight minutes. Completed mattes
appear in **Generated downloads**.
In Premiere, place the original footage on V1, the treated duplicate on V2,
and the matte on V3. Apply **Track Matte Key** to V2 and choose **Video 3**
and **Matte Luma**. Keep one copy of the embedded audio when stacking
multiple mattes. [Adobe's Track Matte Key guide](https://helpx.adobe.com/ee/premiere-pro/how-to/add-track-matte-key.html)

The new recording-based production path starts with an isolated Docker worker
under `video/SessionWorker.Dockerfile`. Its input is an original MP4 plus a
versioned job manifest. It uses source MP4 time in milliseconds for ranges,
captions, Codex dialogue, cover selection, and keyboard alignment. Opening,
cover, and credits frames extend the export without shifting source timestamps.
The video and cover use 1080 × 1620 in portrait and 1620 × 1080 in landscape.
The existing interaction worker remains active until the native Library
replacement is ready for cutover.

Build this image on a Docker host from the repository root:

```sh
docker build -f video/SessionWorker.Dockerfile -t agent-session-worker .
```

On the render host, create an input directory with `source.mp4`, any referenced
assets, and `job.json`. Create a separate empty output directory writable by
the container's unprivileged user. Run with the input mounted read-only:

```sh
docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=/absolute/job/input,target=/input,readonly" \
  --mount "type=bind,source=/absolute/job/output,target=/output" \
  agent-session-worker
```

`session.inspect` accepts `{"version":1,"task":"session.inspect","source":"source.mp4"}`
and produces `source-audio.wav` and `result.json` with the duration and track
start offsets. Use the audio start offset when translating extracted-audio
timestamps back to the original MP4.

`session.render` accepts, for example:

```json
{
  "version": 1,
  "task": "session.render",
  "source": "source.mp4",
  "title": "Building the first preview",
  "hook": "Can we find the bug?",
  "orientation": "portrait",
  "openingMs": 2500,
  "creditsMs": 2000,
  "coverMs": 1000,
  "captions": [{ "startMs": 1000, "endMs": 3500, "text": "Let’s start with the trace." }]
}
```

Omit `startMs` and `endMs` to render the whole recording. Optional fields include
`opening`, `credits`, `coverImage` (staged PNG, JPEG, or WebP),
`includeCoverFrame`, and `coverOnly`. Use `replies` like `captions` with a
`speaker` label, and `voice` with `startMs`, `endMs`, and the staged audio
`file`. Supply either `keys` with `startMs` and `key`, or normalized
`keyboardEvents` with `keyboardMs` and `key` plus two `keyboardAnchors`
containing `keyboardMs` and `sourceMs`. Logger-specific parsing and anchor
review belong upstream of this interface.

The render produces `cover.png` and normally `video.mp4`. Only collect outputs
after a successful exit with `result.json`. Use a fresh output directory for
each retry. Progress is emitted as JSON lines on stdout. Inputs and outputs
use flat filenames and the Docker build context excludes session data and
credentials. Provider-specific staging and collection can use this same
mount-based contract.

## Voice transcription

The web client records audio and sends it to the same FIFO request queue. To
enable local transcription:

```bash
python3 -m venv voice/.venv
voice/.venv/bin/pip install -r voice/requirements.txt
```

The original recording is stored before transcription begins.

Responses to new typed and recorded requests are spoken by default through the
web browser's native speech synthesis. **Respond silently** suppresses speech
for that request and persists as a browser-local preference. This live-response
speech remains on the client device; the server-side speech service is reserved
for disclosed video narration. Written responses render GitHub-flavored Markdown after
HTML sanitization. Before speech playback, Markdown structure and formatting
punctuation are converted into natural pauses and spoken labels; code blocks are
left visible and summarized rather than read punctuation by punctuation. In
Agent responses on web and mobile, phone numbers and email addresses become
inline copy controls automatically. Short Markdown inline-code values are the
explicit copy mechanism for other exact reusable text; fenced code blocks and
ordinary links keep their existing behavior. Copy controls preserve the exact
displayed value and confirm success.

## Deployment

`systemd/agent-slayer.service.example` is a reference only. Update its paths,
copy it into the user systemd directory, and enable it during the separate
deployment step.

After deploying an application update with no pending database migration,
install the exact dependency set, build the generated React client, and only
then restart the installed user service:

```bash
cd /home/nate/code/agent-slayer
npm ci
npm run build:web

systemctl --user restart agent-slayer.service
systemctl --user status agent-slayer.service --no-pager
journalctl --user -u agent-slayer.service -n 100 --no-pager
```

`npm ci` does not run `build:web`. The installed systemd service launches
`node src/server.mjs` directly, so it also does not invoke npm's `prestart`
hook. A restart before the explicit build leaves the server without
`public/ui/index.html`.

PDF generation additionally requires one browser installation per server (and
again when Playwright requests a newer revision): run
`npm run install:pdf-browser` before restarting the service.

When an update includes a database migration, stop the running writer before
changing the database. If the dependency lock changed, install the exact
dependency set while the service is stopped. Apply the reviewed MariaDB
migration only after creating a current dump, then verify and start the service
again:

```bash
cd /home/nate/code/agent-slayer

systemctl --user stop agent-slayer.service
npm ci
npm run build:web

SLAYER_MIGRATION_BACKUP_CONFIRMED=1 \
SLAYER_MIGRATION_WRITERS_STOPPED=1 \
npm run db:migrate
npm run db:verify

# If the update changes db/identity/migrations.sql, run this pair too (or
# instead, when only the identity database changed):
SLAYER_MIGRATION_BACKUP_CONFIRMED=1 \
SLAYER_MIGRATION_WRITERS_STOPPED=1 \
npm run identity:migrate
npm run identity:verify

systemctl --user start agent-slayer.service
systemctl --user status agent-slayer.service --no-pager
journalctl --user -u agent-slayer.service -n 100 --no-pager
```

The Agent and Identity databases have independent migration ledgers. Run the
`db:*` pair when `db/migrations.sql` changed, the `identity:*` pair when
`db/identity/migrations.sql` changed, and both pairs when both ledgers changed.
The current person/account consolidation requires the `identity:*` pair. Both
migration runners use the same backup-confirmed and writers-stopped flags shown
above.

Do not start the service if migration or verification fails. MariaDB DDL may
commit implicitly, so each migration must state its own safe replay and recovery
rules rather than assuming a transaction can roll back the complete schema
change. Database comment changes are applied by the migration runner along with the
deployed revision.

### RunPod worker deployment

Publish from the production Agent checkout. Docker reuses the publisher login.
If a login is needed, use `sudo -H docker login registry.timev3tech.com --username publisher`.

```bash
cd /srv/agent-timev3tech
sudo -H bash scripts/publish-runpod-worker.sh registry.timev3tech.com
sudo -H bash scripts/publish-runpod-worker.sh --gpu registry.timev3tech.com
```

Each command prints its tagged image address. Use
`agent-director-transcription` on the **gpu** Queue endpoint and
`agent-director-extraction` on **cpu**. The CPU image includes Chromium and
Remotion for 3D speech shorts, storytelling, and Clock Scenes. Its audio analysis uses FFmpeg, SciPy,
librosa, and Chromium's AnalyserNode. Both images support audio extraction
and loudness normalization. The GPU image uses CUDA 12.9 and cuDNN 9,
with PaddlePaddle and PaddleOCR installed separately from Whisper.
Screen OCR runs on that same GPU endpoint. PaddleOCR downloads its models
on first use and can cache them under `/runpod-volume/paddleocr-cache`. For cached model
weights, set the GPU endpoint’s **Model** field
to `https://huggingface.co/Systran/faster-whisper-large-v3`. The image can
also download the public model at runtime.

Set `R2_ACCOUNT_ID` and `R2_BUCKET` on both workers. Their image pulls use
the same registry reader credential. Size the container disk for the
original MP4 and its staged outputs. The GPU worker also needs room for
model weights when downloading them locally.

Set `RUNPOD_GPU_ENDPOINT_ID` in the Agent server’s `.env` to the GPU
endpoint ID. Keep the CPU ID in `RUNPOD_ENDPOINT_ID` and use a
`RUNPOD_API_KEY` with access to both endpoints. Let any transcription
already queued on the CPU finish before switching that endpoint to the
new CPU-only image.

## Journal scheduling

Trackers remain unscheduled until `tracker_asking_schedule_set` sets a first
period start, structured recurrence, and time zone. The React Journal screen
exposes the basic schedule directly on each tracker:
Not scheduled, Daily, Weekly, or Monthly, plus the first period date. Weekly
schedules use that date's weekday and monthly schedules use its day of month;
the browser's IANA time zone preserves local period boundaries.
Turning off the asking schedule preserves the tracker and its observations.

Check-in and calendar planning prompts were retired in schema version 59, and
the remaining personal to-do planning-prompt field was retired in version 63.
Journal scheduling remains ordinary calendar-period infrastructure and does not
generate a separate queue of questions or phone notifications.

## Web correspondence, music, and account

The web-only **Correspondence** section consolidates synchronized email,
messages, calls, and voicemail on one filterable and groupable screen. **Sync
email** performs an explicit JMAP-to-correspondence synchronization; JMAP remains
authoritative. The mirror retains every current JMAP mailbox membership rather
than reducing an email to one folder, preserves provider mailbox names, roles,
and hierarchy, and retains the complete active keyword set so unread state is
not inferred from folder placement. A complete email synchronization replaces
those provider-owned memberships atomically with the corresponding message.
The first synchronization imports and commits bounded 100-message batches and
reports literal progress without retaining the account's message bodies in
process memory. Temporary `jmap_email_sync_work` and
`jmap_email_sync_work_items` rows hold only operational checkpoint and ID data;
both tables are empty after a successful baseline. They allow another explicit
sync to resume after a process restart. The initiating HTTP request
returns immediately while the browser polls status, so proxy timeouts do not
own the job lifetime. Only a completed baseline records its Email state; later
synchronization consumes paginated `Email/changes`, and an expired provider
cursor falls back to a new full baseline instead of silently treating the
mirror as current.
Correspondence has no independent tag system. Its domain-owned read accepts
inclusive occurred-from and exclusive occurred-before boundaries and can filter
known participants by one exact contact tag, then either return correspondence
items or bounded contact summaries with counts and first/latest occurrences.
The same filters back the web Correspondence screen and the agent tool. The tag
remains owned by the contact; filtering never copies or assigns it to provider
correspondence. User organization also uses the existing object relationships
exposed by the selection and network controls. These links organize local
objects without modifying provider correspondence or the linked endpoint.
Calendar events and personal to-dos deliberately have no direct relationship.
Phone synchronization remains mobile-only.

The same Correspondence screen owns native Time v3 composition. Its LCD preview
uses the node's exact 20×4 wrapping rules and renders the inbound arrow and
two-cell first-row cost that the receiver will see. Native delivery is available only to
contacts explicitly given a receivable Time v3 person method; it creates paired
outbound and inbound person-owned correspondence rather than mutating a
provider mirror. Any approved Time v3 contact can open a bounded conversation
view, including before the first message, containing only that person's inbound
and outbound Time v3 messages. Composition lives in that view beside the exact
LCD preview. The preview remains a reusable component for later message and
Time v3 page editors rather than being owned by correspondence composition.

The web-only **Music** section follows Files in navigation, reads the same
authenticated library as mobile, groups recordings by release or work, and
uses the same queue-only concert model: library actions only add music, the
assembled concert is the sole playback source, and disclosed AI-voice
introductions precede its tracks. A persistent concert player remains available
while navigating the web application. **Account** combines Profile, AI Usage,
and browser access-token management. Profile facts are first-class selectable
objects. Profile also owns a browser-local appearance preference. It accepts a
dark six-digit base hex color and derives the web interface's sidebar, accents,
borders, focus states, and tinted surfaces from that color; `#0e001e` is the
default. This presentation preference is deliberately not an agent-readable
profile fact and does not require domain or identity schema state.
The native mobile client uses that same default `#0e001e` purple base and a
dark derived palette. It does not mirror a web selection because the web
preference is intentionally local to one browser rather than stored on the
person or exposed through an authenticated API.

`sms_draft_create` prepares an unsent structured handoff for one exact contact
and receivable phone method. Mobile opens the normal Messages app with recipient
and body populated; web offers copy and SMS-app controls. A draft is never
reported as sent and does not become correspondence until phone synchronization
observes the sent message.
