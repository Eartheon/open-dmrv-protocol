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
| `/register` → `/on_register` | Programme registrar | `registrationResults` | Accepted registration, assigned roles, permissions and plan |
| `/monitor` → `/on_monitor` | Measurement provider | `evidenceManifest` | Registration binding, parcel-month series, custodian, register and file fingerprints |
| `/report` → `/on_report` | Reporting provider | `periodReport` | Current evidence, QC, method versions, ordered signed claims and units |
| `/verify` → `/on_verify` | Independent assurance provider | `verificationResult` | Developer declaration, report digest, per-claim assessments, findings and disposition |
| `/attest` → `/on_attest` | Programme authority | `attestation` | Accepted verification, same report and claim references, unchanged quantities, qualifications and evidence root |

The domestic CCTS-inspired Bharat Climate Register designates the Department of Climate Action. Voluntary Canopy Standard designates the Canopy Programme Council. These are examples of programme policy; neither models statutory eligibility.

## Transport, proofs and recovery

See the [implementer guide](protocol/v0.1.0/README.md) for the common envelope. The pilot uses unversioned loopback paths and `application/vnd.open-dmrv+json;version=0.1.0`. The signed context names the action, protocol, profile, domain, timestamp, activity, subjects, sender/receiver parties, agents and roles. A request specifies a directory-bound callback URI. Each callback has a fresh message ID and `correlationId` equal to the original message ID. A completed exchange returns `status: completed` and `completedAt` alongside the result. A negative review is a completed business decision.

`Idempotency-Key` equals `context.messageId`. The receiving service commits the inbox or result and signed ACK together before returning 202 for a request or 200 for a callback. A matching retry returns the stored ACK; different signed content under the same ID yields 409. The sender saves the signed packet before sending. Retry uses that packet. Signing a new version is a distinct operation. A valid ACK establishes receipt only.

The local directory pins P-256 public keys by participant. Proofs bind the document and proof options using the sandbox's ECDSA/JCS implementation. Envelope proofs use `authentication` and the message ID as challenge. Records use `assertionMethod`; access tickets use `capabilityDelegation`. References contain an ID and a SHA-256 digest of the canonical **signed** object. A CSV fingerprint instead covers the exact UTF-8 file bytes, including line breaks.

## Evidence, calculations and revision

- Each plot has one simulated reading per intersected calendar month, starting on the first in-period day of that month. The register includes date, product, parcel, cloud cover, NDVI and a synthetic PNG fingerprint. The mask illustrates cloud cover. NDVI is generated independently. No carbon estimate follows from the image alone.
- The monitor holds the source CSV. The assigned reporter, verifier and attester request signed two-minute grants tied to requester, asset, purpose and period. Each checks the downloaded bytes and rebuilds the active register before signing. A developer-side fingerprint check compares submissions with other projects in this pilot. This detects exact reuse, with no claim of broader double-counting prevention.
- Entry hashes cover each canonical row including sequence and predecessor hash (`null` for the first), excluding its own hash. Ordered entry hashes are Merkle leaves. Each parent hashes the canonical two-element array of child digest strings; duplicate the last child at odd levels. A single leaf is its own root.
- A monitoring correction appends withdrawals for all currently active rows and appends a replacement snapshot. Prior entries stay in the chain and root. Only active observations enter calculations. A report-only correction uses the same manifest. New records carry `revisionOf`, `supersedes`, `revisionReason` and a new ID. Earlier declarations and reviews remain tied to their original version.
- `changes_requested` names `monitor` or `report` as the restart point. `rejected` closes that period. Only `verified_with_qualifications` advances in this synthetic programme. The authority explicitly endorses the qualifications. One accepted period can be followed by a later non-overlapping period with fresh permissions and a digest reference to the previous report.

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
