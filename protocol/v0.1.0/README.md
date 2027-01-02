# Open dMRV 0.1.0 — implementer guide

**Candidate for interoperability testing.** This document defines the HTTP binding and cross-message rules for `0.1.0`. [schema.json](schema.json) defines JSON structure, [openapi.json](openapi.json) defines operations, and [errors.json](errors.json) maps protocol errors to HTTP status codes. These files supersede the 0.0.1 discussion draft for this version. A profile may narrow the rules. The examples use fictional identities and synthetic data. They end at attestation.

## Start without an SDK

1. Import `openapi.json` into an OpenAPI **3.1** tool. Use a JSON Schema **2020-12** validator with `date`, `date-time` and `uri` format assertions enabled. Load the entire schema locally; it has no external references. The root validates any action envelope. Use `#/$defs/Core_register` for a particular operation and profile, `#/$defs/register` for both profiles or `#/$defs/Ack` for a receipt. Keep the document root when resolving references.
2. Follow the table below from left to right. All ten example files are part of one transaction. [receipts.json](examples/receipts.json) is a fixture index keyed by action. Each value is a complete HTTP response body. [trust.json](examples/trust.json) maps fixture roles to pinned public PEM keys, proof domains and verification method IDs. Use these keys only for the examples.
3. Verify each request and callback, their receipts, every embedded signed result and the links between results. For example, `verify.message.claim.digest` equals the fingerprint of `on_report.message.claim`, including its proof. Check the raw byte digest of [reading.csv](examples/reading.csv) against the manifest. Preserve LF endings.
4. For a live implementation, provision your own identities, endpoints and keys. Generate fresh messages. The static signatures, timestamps, demonstration grant and `.example` URLs are offline test vectors.

| Request and core inputs | Completed callback and result field |
| --- | --- |
| [register](examples/register.json) — `registrations[]` with `kind` and `object` | [on_register](examples/on_register.json) — `registrationResults[]`, one per object in request order |
| [monitor](examples/monitor.json) — `registration`, `observationRequest` | [on_monitor](examples/on_monitor.json) — `evidenceManifest` |
| [report](examples/report.json) — `evidence[]`, `methodologies[]`, `claimTypes[]` | [on_report](examples/on_report.json) — `claim` |
| [verify](examples/verify.json) — `claim`, `verificationScope[]` | [on_verify](examples/on_verify.json) — `verificationResult` |
| [attest](examples/attest.json) — `claim`, `verificationResult` | [on_attest](examples/on_attest.json) — `attestation` |

For example, with `jq`, `curl` and an already signed, authorised **live** `register.json`:

```sh
curl --fail-with-body --proto '=https' "$REGISTRY/register" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/vnd.open-dmrv+json;version=0.1.0' \
  -H "Idempotency-Key: $(jq -r .context.messageId register.json)" \
  --data-binary @register.json
```

## Discovery and profiles

GET `/.well-known/open-dmrv` from a **preconfigured** participant origin. Expect HTTP 200 and signed [Capabilities](examples/capabilities.json). Match the expected `partyId`, `agentId`, `baseUrl`, supported receiving `actions`, `profiles`, exact `version` and `mediaType`. Verify the proof against a separately trusted key and permitted verification method. The advertised methods are identifiers. Trust anchors, key rotation, eligibility and mandates are deployment responsibilities. Do not silently downgrade or infer permission from an offer.

- **`core`**: one signed claim per completed report. The claim's type array contains `Claim`; methods supply the specialised statement. The verifier and authority reference this claim directly. The downloadable transaction uses this profile.
- **`oncm-pilot`**: `domain: carbon:pilot`. The local application supports this profile only. The request includes a full synthetic `period` snapshot in addition to explicit inputs. `transactionId` is the period ID, `activityId` the project ID. The snapshot's plan and prior records must agree with the explicit inputs. `on_report` supplies `periodReport` with individually signed `claims`. `verify` takes `report` and the developer's signed `declaration` about that exact report. `attest` takes `report` and `verificationResult`. Assessment rows reference claims in report order. The programme accepts only qualified approvals in this synthetic pilot. The registration list has one activity. The pilot `asset` must match its single `assets[]` entry. Farmer consent and simulated provider search are separate sandbox services.

Profiles are selected before sending. A recipient must check the requested profile and its own assigned role. Raw evidence, private keys and bearer credentials must stay out of envelopes. Use access-controlled references. Full pilot snapshots are unsuitable for real personal data.

## Delivery and processing

Use HTTPS, UTF-8 JSON, and an authenticated channel (bearer token or mutual TLS) for protected routes. The SDK HTTP helpers support bearer tokens; use your own transport for mTLS. Only isolated tests and the local sandbox may use HTTP on `127.0.0.1`. The content type shown above and `Idempotency-Key: <context.messageId>` apply to **both** requests and callbacks. Other resources and responses use `application/json`.

1. POST to `/{action}`. `context.action` must equal the path action. `context.protocol` is `org.open-dmrv`. Generate distinct lowercase UUID URNs for each `messageId`. Reuse the `transactionId` for related exchanges. Use UTC timestamps ending in `Z` and inclusive calendar dates for observation bounds. Reject reversed periods. Preserve subject order.
2. Validate the packet, expected party, agent, role, version, profile, sender signature, clock policy, subject scope and endpoint authorisation. Match the callback URI to a pre-approved destination for that sender and action. Never fetch an arbitrary URL from a message. Apply payload, nesting, time and rate limits at ingress. Reject duplicate JSON names before object deserialisation. The SDK object APIs assume unambiguous parsed input.
3. Bind the message ID to the fingerprint of the **whole signed packet**. Commit it, the accepted work and the signed ACK atomically. Return HTTP **202** with `Ack` for requests, HTTP **200** with `Ack` for callbacks. Verify the receipt's `receiver`, `messageId`, `digest`, proof and expected HTTP status. An ACK establishes durable receipt only. Cap ACKs and NACKs at 64 KiB.
4. On timeout or retryable transport failure, resend the original signed packet unchanged with bounded backoff within the advertised `retentionDays`. A matching retry must return the stored receipt with no repeated business effect. Different signed content under a used ID yields HTTP 409 `CONFLICTING_MESSAGE`. A corrected submission needs a new ID. Reconcile uncertain outcomes after retention before reissuing work.
5. On completion POST `on_{action}` to the approved `context.callbackUri` (default path `/on_{action}`) with a new message ID and `correlationId` equal to the original message ID. Reverse the complete sender and receiver identities. Keep version, profile, transaction, activity, domain and ordered subjects unchanged. Match exactly one outstanding request. `status: completed` includes `completedAt` and the action result, including a negative business decision. A processing failure after acceptance uses `status: failed`, `completedAt` and `error` without a result. Both callbacks require signatures and receipts.
6. For immediate rejection return the HTTP status in `errors.json` and a [NACK](examples/nack.json). A NACK is a transport response, never a signed business result. Use `error.pointer` for a JSON Pointer into the submitted document. Do not disclose secrets in errors. Reconcile failures using the original message ID.

The standalone core SDK transport helpers require a path ending in the action name. The [federation binding](../v0.3.0/README.md#callback-routing) supports additional authorised paths through the signed directory and its own transport adapters. The signed action name always stays the same.

## Proofs and references

Use JSON-compatible plain objects, unique member names, valid Unicode and finite IEEE-754 numbers. Limit integers to ±(2⁵³−1); encode higher-precision values as profile-defined strings. Canonical bytes are UTF-8 [RFC 8785 JCS](https://www.rfc-editor.org/rfc/rfc8785) with no BOM or trailing newline.

- `digest` is `sha256:` plus 64 lowercase hex digits. For an object, hash its canonical bytes **including** the proof; for an asset, hash its original bytes. A `Reference` carries `id` and `digest`. Check both against the resolved object.
- The proof uses `DataIntegrityProof`, `ecdsa-jcs-2019`, P-256 and SHA-256. Form `D` by removing only the top-level `proof` from the signed document. Form `P` by removing `proofValue` from that proof. When `D` has an `@context`, copy it into `P`. The signature input is `SHA256(JCS(P)) || SHA256(JCS(D))`, concatenating raw bytes, options first. Use ECDSA with SHA-256 on this 64-byte input. Encode the signature as two unsigned big-endian 32-byte values `r || s`, base58btc with multibase prefix `z`. Use a maintained cryptography library.
- Require the independently configured proof `domain`, `verificationMethod`, key, purpose and challenge. Proof domain is the trust domain; `context.domain` identifies the business domain. For envelopes use `authentication` and the `messageId` challenge. Access requests use their own ID as challenge. Use `capabilityDelegation` for grants and `assertionMethod` for records, declarations, receipts, capabilities and status.
- Check each embedded proof with its issuer's authorised key. The outer signature alone cannot validate a delegated report. Check all referenced IDs, digests, scope, validity, independence and decision constraints separately. The verifier must be independent of the implementer, monitor and reporter. Endorse only a currently accepted verification for the same claim or report, retaining qualifications. Signature validation provides no scientific assurance.

## Resolution and revisions

Use GET `/{collection}/{id}` at the trusted issuing service, percent-encoding the entire resource ID as one path segment. The collections are `registrations`, `evidence-manifests`, `claims`, `reports`, `verification-results`, `attestations` and `status`. Verify the returned proof and ID before use. `reports` is specific to the period profile. Resource IDs and signed objects are immutable. Corrections reference the predecessor via `revisionOf` (ID), `supersedes` (fingerprint) and `revisionReason`. Preserve prior records.

GET `/status/{id}` returns a signed [status statement](examples/status.json), separate from the original. Check `objectId`, issuer, `effectiveFrom`, optional `effectiveUntil` and current state. `active` describes currency, not a positive decision. Treat expired, revoked, suspended, withdrawn, superseded or unresolved inputs as ineligible for new decisions. Follow `supersededBy` only after obtaining and validating the replacement. A missing record gives HTTP 404. The pilot implements creation and supersession; other transitions are reserved for subsequent lifecycle work.

For protected assets POST a signed [AccessRequest](examples/access-request.json) to the approved custodian's `/evidence/access-grants`. Check requester mandate, purpose, period, asset and applicable permissions. A **201** response contains an [AccessGrant](examples/access-grant.json). Verify the custodian, scope, asset digest and `expires` (Unix milliseconds) before access. Use the custodian's authenticated retrieval service and verify the bytes. The asset download transport is provider-specific.

## Compatibility

Use exact version matching. A 0.0.1 discussion example is not a valid 0.1.0 packet. Preserve historical signatures; never rewrite a signed object to change its version. The pilot leaves earlier journals readable and indexes new 0.1.0 objects at issuance. In-flight 0.0.1 work should finish on its original software before switching. Neither SDK supplies a durable inbox, a trusted participant registry or an accreditation policy.
