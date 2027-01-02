# assurance-v1 · cumulative disclosure

Negotiate via the signed network directory. The five actions, HTTP paths, proof rules, receipts and core media version stay unchanged. Both parties must advertise `assurance-v1` in `profiles` and the chosen mode in `bundleModes`. Set `context.profile` on each exchange, including callbacks. Reject a missing bundle, an unsupported mode or an attempted downgrade. The [network schema](../../v0.3.0/schema.json) defines `Assurance_<action>`, `BundleEntry` and `AssuranceBundle`; use the [OpenAPI document](../../v0.3.0/openapi.json) with these additional checks.

One transaction covers one activity, one inclusive window, one manifest and one reported claim. A new period uses a new transaction. This interoperable subset uses the signed `Claim` as the exact report; the older multi-claim ONCM pilot remains separate.

## Ordered history

Append to the previous request's `message.assurance.entries`. The outer request signature protects the complete presentation. Never modify an upstream record.

| Request | Additional mandatory signed entries, in order |
|---|---|
| register | Implementor `Activity`, then one `Participation` per ordered subject, signed by its mapped controller |
| monitor | Accepted `RegistrationResult` |
| report | `EvidenceManifest` for that registration, period and ordered subjects |
| verify | `Claim` supported by that manifest, then implementor `DeveloperDeclaration` whose `report` references the exact claim |
| attest | Independent `VerificationResult` for that claim, with a positive outcome |

Controllers may sign in any order after the activity is signed. Present their records in subject order. Check the registration result against the latest participation time and allow the specified clock skew at each step.

Every entry carries `kind`, `issuer` and `reference` (`id`, SHA-256 digest of the entire signed object). `embedded` includes every `record`, `referenced` omits all records, `hybrid` may include any subset. Use protected, issuer-authorised resolution; never dereference a URL supplied in the presentation. Preload missing records into a resolver before validation. Unavailable mandatory records block processing. Hybrid with signed summaries and separate access-controlled asset references is recommended. Raw files, secrets and personal data do not belong in the bundle.

`Activity.id` equals `activityId`; `periodId` equals `transactionId` throughout. `controllers` follows subject order. Independently check rights to each parcel before accepting the mapping. The registration payload is one `{kind:"Activity", object:{id,scope}}`. The `Participation.activity` reference binds the entire signed activity, including scope. Consent expires at `expiresAt`; a fresh signed status must also authorise reliance. Participation does not grant raw evidence access.

For each of the five signed business results, add `periodId` and `basis` before signing. `basis` is the SHA-256 JCS digest of the ordered array of **only** `{kind,issuer,reference}` for every entry in that action's input. Exclude `record` and `mode` so the same signed history can be presented with different disclosure. Check each prefix independently. Require distinct IDs, matching activities, original issuer signatures and roles, exact references and subjects, same window, chronological issuance within 60 seconds skew and proof creation within 60 seconds of issuance. For revisions traverse `revisionOf` and `supersedes` to the original with the same issuer, kind, activity and period; reject missing or cyclic history and chains over 32 versions. Preserve qualifications in the attestation. The verifier must declare independence from all actual producers and belong to a separate organisation.

Authenticate envelopes and validate request/response correlation before checking the chain. The responder must obtain fresh signed `Status` for every input record before completing a decision: issuer, object ID and kind must match, proof age at most 60 seconds, current effective window and state `active`. `Exchange` checks these on outbound completed callbacks. Preload statuses outside the mailbox transaction. Receipt is distinct from reliance: downstream consumers must recheck currency, current reservations, programme mandates and scientific evidence before relying on results. Service refusal uses a signed `failed` callback. No positive result is inferred from an ACK.

## REST exchange

Read the [network binding](../../v0.3.0/README.md) for mutual TLS, canonical JSON, signed receipts, credential selection, reservations and evidence consent. A REST-only participant needs `v0.3.0/schema.json`, `openapi.json`, `errors.json` and these rules. All participant endpoints use the configured origin. The following ancillary operations use canonical `application/json`; a successful POST returns HTTP 200 with the exact signed document after authenticated, idempotent storage. The application must check the recipient and local policy. Reject conflicting replacements; do not interpret an echo as authorisation.

| Endpoint | Sender → recipient | Document and checks |
|---|---|---|
| `POST /participation/invitations` | Implementor → mapped controller | Signed `Activity`; check ordered controller mapping, activity ID, namespace and window. All listed aliases and controller IDs are disclosed to each recipient. Use pseudonyms and obtain permission for this disclosure. |
| `POST /participation/decisions` | Controller → activity issuer | `Participation`, signed under the controller mandate. Match the stored activity digest, period, subject and controller. Refusing to sign prevents progression. |
| `POST /participation/disclosures` | Evidence requester → controller | Signed `EvidenceRequest` with `authentication` purpose, its ID as challenge and proof within 60 seconds. Check the requester role, participation and custodian. Each grant or revocation is a separate `Consent` sent by the controller to `/evidence/consents` at the custodian. |
| `GET /status/{id}` | Authorised relying party → issuer | Percent-encode the complete record ID as one segment. Return HTTP 200 with signed `Status`. Refuse superseded records and effective revocations even if marked active. For accepted registrations the issuing registry must reconfirm the reservation with the coordinator before returning active status. |

For a two-parcel `/verify`, the required order is activity, two participations, registration result, manifest, claim and declaration. `message.claim` equals the sixth entry's reference. The signed `/on_verify` business result carries the digest of all seven descriptors as `basis`. The implementor adds that result as entry eight for `/attest`. The final attestation binds all eight. An implementation can construct the descriptor array with `entries.map(({kind, issuer, reference}) => ({kind, issuer, reference}))` and hash its RFC 8785 UTF-8 bytes as `sha256:` plus lowercase hex. A missing record or unavailable status blocks a completed decision. The lab embeds all signed summaries in hybrid mode and exchanges the raw evidence separately. Referenced deployments agree a protected record retrieval service and permissions before advertising that mode.
