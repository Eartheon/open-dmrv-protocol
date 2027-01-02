# Open dMRV for ONCM: period-report pilot

**Proposal for discussion · `carbon:pilot` · [wire version 0.1.0](protocol/v0.1.0/README.md), profile `oncm-pilot`.** This document describes the [executable example](example-app/README.md). It carries no institutional endorsement. Both programmes, all actors, credentials and method versions are fictional. There is no issuance, retirement or trading.

## Contract between participating organisations

The unit of work is a project (`activityId`) and one inclusive monitoring period (`transactionId`). A registration fixes parcels, controllers, crediting window, time zone, monitoring cadence, selected organisations, buffer and versioned method definitions. The developer coordinates handoffs. Each participant keeps the messages it exchanged, its local decisions and its own keys. No receiver reads another workspace's database.

The pilot preconfigures agreement to this profile. Each service advertises its version, supported incoming actions, profile and signing method at `/.well-known/open-dmrv`. A network deployment must require mutual selection before exchanging records. A `core` peer expecting a single `claim` cannot infer support for `periodReport`.

1. The developer queries both programme directories. The simulated Beckn interaction sends `/search` and returns a signed `on_search` catalogue synchronously. Capability is an offer. Assignment is per role. An implementor can monitor and report in-house, delegate either, or assign both to one provider. A verifier must be a different organisation from the developer, controllers, monitor and reporter.
2. Every selected controller signs a period-specific authorisation covering their own plots, purpose and plan digest. The pilot uses individual farmers. A production cooperative would have to demonstrate its mandate for each plot. Permission uses the separate sandbox protocol `org.open-dmrv.sandbox.land-permission` (`/consent`, `/on_consent`).
3. The developer initiates the five exchanges below in order. The `message.period` request snapshot contains the plan, project and period identifiers, previous report reference and preceding signed records. `/verify` also carries `message.declaration`, signed by the developer over the exact report reference even when a provider prepared it.

| POST → signed manual callback | Receiver | Callback member under `message` | What the recipient checks |
| --- | --- | --- | --- |
| `/register` → `/on_register` | Programme registrar | `registrationResults` | Signed decision, scope, policy, assigned roles, permissions and plan |
| `/monitor` → `/on_monitor` | Measurement provider | `evidenceManifest` | Registration binding, parcel-month series, custodian, register and file fingerprints |
| `/report` → `/on_report` | Reporting provider | `periodReport` | Current evidence, QC, method versions, ordered signed claims and units |
| `/verify` → `/on_verify` | Independent assurance provider | `verificationResult` | Developer declaration, report digest, per-claim assessments, findings and disposition |
| `/attest` → `/on_attest` | Programme authority | `attestation` | Accepted verification, same report and claim references, unchanged quantities, qualifications and evidence root |

The domestic CCTS-inspired Bharat Climate Register designates the Department of Climate Action. Voluntary Canopy Standard designates the Canopy Programme Council. These are examples of programme policy; neither models statutory eligibility.

Registration uses the [optional `oncm-registration` profile](protocol/profiles/oncm-registration/README.md) in both directions. The other four exchanges use `oncm-pilot`. The registry may reject an eligible application, request changes, send a single interim review notice, offer a smaller scope or approve the full application. Only full approval enables monitoring. Applicants confirm a partial offer through a fresh, linked application with new permissions. Reconsideration of a rejection goes back to the same registry. Each signed decision includes the public policy in force, reason, assessment and review route. Programme policy changes apply to subsequent decisions, including pending applications.

## Transport, proofs and recovery

See the [implementer guide](protocol/v0.1.0/README.md) for the common envelope. The pilot uses unversioned loopback paths and `application/vnd.open-dmrv+json;version=0.1.0`. The signed context names the action, protocol, profile, domain, timestamp, activity, subjects, sender/receiver parties, agents and roles. A request specifies a directory-bound callback URI. Each callback has a fresh message ID and `correlationId` equal to the original message ID. A completed exchange returns `status: completed` and `completedAt` alongside the result. A negative review is a completed business decision.

`Idempotency-Key` equals `context.messageId`. The receiving service commits the inbox or result and signed ACK together before returning 202 for a request or 200 for a callback. A matching retry returns the stored ACK; different signed content under the same ID yields 409. The sender saves the signed packet before sending. Retry uses that packet. Signing a new version is a distinct operation. A valid ACK establishes receipt only.

The local directory pins P-256 public keys by participant. Proofs bind the document and proof options using the sandbox's ECDSA/JCS implementation. Envelope proofs use `authentication` and the message ID as challenge. Records use `assertionMethod`; access tickets use `capabilityDelegation`. References contain an ID and a SHA-256 digest of the canonical **signed** object. A CSV fingerprint instead covers the exact UTF-8 file bytes, including line breaks.

## Evidence, calculations and revision

- The v0.2 pilot adds plan fields `projectStart`, `projectEnd`, `clock`, `cropCycles` and `provider`. `realtime` closes after the last day in India. `simulation` closes at the end of the final replay day. `closure` records the mode and effective date separately from `issuedAt`. All participating services must implement the same pilot extensions. The generic 0.1.0 schemas alone do not enforce these business rules.
- Each plot has one simulated reading per intersected calendar month. The built-in provider generates a cloud-mask PNG and independent NDVI series. The scene-index adapter accepts clipped monthly summaries with acquisition, footprint and processing provenance. In that mode the register fingerprints each canonical summary. No carbon estimate follows from imagery alone.
- An evidence manifest has the primary CSV in `asset` and `assets[0]`. Optional supporting files follow it in `assets`; `support` maps each ID and digest to a parcel, date and source. Their descriptors enter the evidence register. Reviewers check all assets before signing. Draft history stays with the monitor.
- The monitor holds the source CSV. The assigned reporter, verifier and attester request signed two-minute grants tied to requester, asset, purpose and period. Each checks the downloaded bytes and rebuilds the active register before signing. A developer-side fingerprint check compares submissions with other projects in this pilot. This detects exact reuse, with no claim of broader double-counting prevention.
- Entry hashes cover each canonical row including sequence and predecessor hash (`null` for the first), excluding its own hash. Ordered entry hashes are Merkle leaves. Each parent hashes the canonical two-element array of child digest strings; duplicate the last child at odd levels. A single leaf is its own root.
- A monitoring correction appends withdrawals for all currently active rows and appends a replacement snapshot. Prior entries stay in the chain and root. Only active observations enter calculations. A report-only correction uses the same manifest. New records carry `revisionOf`, `supersedes`, `revisionReason` and a new ID. Earlier declarations and reviews remain tied to their original version.
- `changes_requested` names `monitor` or `report` as the restart point. `rejected` closes that period. Only `verified_with_qualifications` advances in this synthetic programme. The authority explicitly endorses the qualifications. One accepted period can be followed by a later non-overlapping period with fresh permissions and a digest reference to the previous report.
- `claimDecisions` records reasons in assessment order. Individual rejected or insufficiently evidenced claims have `verified: null`. The attestation includes only qualified claims with numeric verified quantities, including zero. The separate status statement can be suspended, reinstated, revoked or manually expired by the issuing authority.
- Consent refusal and withdrawal end the entire period. The separate permission service checks the coordinator's current state before further work and evidence access.

## Synthetic evidence and assurance

New plans pin `evidenceProfile: "synthetic/2"`. Existing signed plans retain their original fields and replay rules. The following are bilateral pilot services and profile extensions. The five core exchanges and SDK envelope version are unchanged.

**Generation.** The monitor selects a scenario and seed. The [simulator](example-app/pilot/simulator.ts) uses the parcel, date and crop calendar to model seasonal vegetation, rainfall and cloud cover. The generated CSV varies selected parameters within the teaching profiles. The manifest, claims, report, review and attestation share `evidenceOrigin`, including generator version, scenario, seed, generation time and whether the CSV matches the generated bytes. A supplied CSV or JSON series requires the actual file or summaries for reproduction. Replay time and signing time remain separate.

**Source signatures.** [EvidenceProvider](example-app/pilot/providers.ts) defines an issuer, instrument, statement type and deterministic projection of the evidence batch. The monitor calls `POST /sources/observe` on separate field, lab (when required) and satellite services. Each verifies the original request, monitor signature, pending permission, closure and QC. A signed statement binds the plan digest, period, evidence revision, CSV fingerprint, origin, instrument and observations. The field station records each sample transfer. The lab verifies the signed collection and includes its digest and matching sample IDs in the results. The satellite service signs individual summary digests in a batch. Exact retries reuse the source record. The signed records enter `manifest.sources` and their digests enter the register. Recipients check the signatures and custody links and reviewers rebuild the register against the retrieved CSV.

The providers share the synthetic inputs, full monitoring request and pilot code. Signatures demonstrate which local key approved the fixture. Instruments, calibration references, sample transfers and laboratory methods are simulated. Uploaded files are supplementary and receive no independent authorship guarantee.

**Overlapping claims.** Delta screens drafts locally against its reservations and the registry's signed policy before consent. Explicit review permits a flagged application to reach the registrar. Delta and the registrar each send signed `POST /overlap/check` requests to both registries before approval. Each compares its own registrations, checks reservation state with Delta and signs the result. Unavailable checks block progression. A positive polygon intersection, intersecting inclusive dates and matching profile codes block the affected scope, even across survey IDs. Boundary contact alone is allowed.

Immediately before signing, the registrar requests a signed hold on the proposed approval via `/registration/hold`. Delta serialises the final conflict check and reservation in SQLite. Concurrent applications may be reviewed; only one can reserve the same scope. The matching callback replaces the hold with the signed decision. A confirmed reduced offer transfers the hold to its revision. Declined or withdrawn permission, a negative final decision or superseded application releases the relevant scope. A registration or attestation status change alone does not free it. Later requests repeat the registry checks; participants recheck the registration status and local conflicts before signing. The [geometry implementation](example-app/pilot/spatial.ts) assumes small convex parcels. One developer coordinates writes. Independent developers, arbitrary boundaries, equivalent methodologies, abandoned holds and privacy rules for wider disclosure remain open.

**Corrections.** A signed review can raise corrective actions (CAR) and clarifications (CL) against a claim, report revision and evidence root. The selected restart step determines the assignee for the round. Each item has severity, due date and instructions. The assignee signs responses as part of the replacement manifest or report. The next verifier decision references the response revision and closes or reopens each item. Open items prevent approval. Observations and forward actions are advisory. A linked period carries forward actions with references to their original signed reviews in its plan. The [walkthrough](example-app/README.md#synthetic-scenarios) includes reproducible exercises.

## Method boundary

The [executable method definitions](example-app/pilot/profiles.ts) pin version 1.0 parameter names, units, evidence labels, bounds, aggregation rules and teaching formulas. The report structure follows the ten sections of ICN's dMRV Monitoring Report Template v1.0 (21 October 2026). The first five codes below adapt its starter examples. The remaining four are pilot extensions. None is an approved quantification methodology.

| Profile | Separate outcome | Illustrative basis |
| --- | --- | --- |
| `GENERIC-ER` | Avoidance, tCO2e | Baseline less project emissions and leakage |
| `BIOCHAR` | Removal, tCO2e | Lower of production and application, organic and permanence fractions, conversion and deductions |
| `ARR` | Removal, tCO2e | Area and stock change; survival checked, NDVI contextual |
| `COOKSTOVE` | Avoidance, tCO2e | Stove count, usage, saved fuel, non-renewable fraction, factor and leakage |
| `RENEWABLE-GRID` | Avoidance, tCO2e | Metered export and grid factor |
| `SOC` | Removal, tCO2e | Soil carbon percentage-point change, density, depth, rock, area and deductions |
| `AWD` | Avoidance, tCO2e | Methane difference per hectare, area, GWP and leakage |
| `REGEN` | Practice adoption, ha | Cover-cropped area and practice record |
| `BIO` | Biodiversity proxy, ha | Habitat area with species observation count |

Each selected method runs for each enrolled parcel. Carbon estimates use the period buffer; area outcomes do not. Results remain separate. Selecting several methods demonstrates transport and review; it does not establish that their benefits are additive or jointly eligible.

`pilot-qc/1` deducts 15 per distinct Must fix code and 5 per distinct Check code from 100, floored at zero. Notes cost zero. Any Must fix blocks submission regardless of score. Checks include required parameters, units, ranges, dates, geolocation, evidence labels, repeated rows, scene coverage, less than 80% monthly meter coverage and modified z-score above 3.5 when MAD is nonzero. Claims more than 5% below computed net get a note. Carbon claims have a 1% upper tolerance; area claims have none. A verified amount cannot exceed either the claim or computed net.

## Decisions for a network pilot

Agree on directory governance, actor identifiers, mandates, accreditation checks and revocation, authenticated transport and key custody, minimum disclosure to each participant, grant expiry and deletion, approved external methods and test vectors, overlap detection, and which qualifications each programme accepts. The local switcher can operate every identity. The example passes full synthetic snapshots to assigned participants, uses a shared codebase for recomputation, and trusts locally supplied public keys. It provides no production identity, external timestamp anchor or independent scientific validation.
