# Open dMRV 0.3.0 · participant network

**Implementation candidate for controlled interoperability trials.** This optional network binding adds authenticated federation to the [0.1.0 core wire rules](../v0.1.0/README.md). The five requests and their callbacks retain `context.version: "0.1.0"` and `application/vnd.open-dmrv+json;version=0.1.0`. The directory release and SDK distributions are `0.3.0`. Negotiate the binding out of band before exchange. Reject mismatches; never fall back to another profile or transport.

[LAN walkthrough](LAN.md) · [OpenAPI 3.1](openapi.json) · [JSON Schema 2020-12](schema.json) · [Error statuses](errors.json) · [Network example](network.example.json) · [Reference storage](store.sql)

Use the root schema for envelopes and `#/$defs/<name>` for supporting types. Resolve local references against the entire schema. Enable date, date-time and URI format assertions. The cross-document checks below are mandatory even when schemas validate. The ONCM period and registration profiles remain available separately. The full period snapshots in the agricultural pilot are unsuitable for federation with personal data.

The [participant workspace guide](WORKSPACE.md) covers the five-action lab. Milestones 0.3.7–0.3.12 add cumulative assurance, typed clients and providers, local onboarding, operator workflows, mixed-language trials and [configurable callback routing](#callback-routing). The release identifier remains 0.3.0.

## 1. Enrolment and authority

Every participant operates a distinct service, private signing key, credentials, durable storage, human or automated decision policy and approved service origin. The network directory contains public metadata. No participant needs read access to another's database. One party may advertise several roles; the sender selects the receiving action individually. An organisation may use a separate party/agent for in-house monitoring and reporting. Use separate party IDs, keys, storage and origins for services exchanging messages. The verifier must be a different organisation from the implementor, monitor and reporter.

* Provision `issuer`, `verificationMethod`, P-256 SPKI PEM `publicKey`, proof `domain`, `businessDomain` and minimum trusted serial through a separately authenticated channel. Obtain `TrustDirectory` from the agreed distribution channel. Verify its schema, `assertionMethod` proof, issuer, proof domain, business domain, version, release and media type. No packet-supplied key or arbitrary resolver URL can bootstrap trust.
* Directory times and credential windows are integer Unix milliseconds. Require `issuedAt` no more than 60 seconds ahead of local time, proof creation within 60 seconds of issuance, and `issuedAt < expiresAt <= issuedAt + 86400000`. Never use an expired directory. Persist the highest serial and signed document digest atomically per deployment; reject older serials or a different digest for the same serial, including after restarts. Require monotonically increasing serials from the authority. Refresh before expiry and immediately on emergency notification; restart workers on a new snapshot. No online revocation feed is assumed. Revocation takes effect locally when the updated directory is applied; bound this delay operationally.
* Require unique party IDs, agent IDs, origins, TLS fingerprints when supplied, key IDs and public keys. An origin is canonical lower-case HTTPS with a DNS name or canonical IPv4 literal and optional non-default port 1–65535. No trailing slash, credentials, path, query, fragment or redirects. Restrict egress to approved destinations. Each `actions` item is an inbound capability. `register`, `monitor`, `report`, `verify`, `attest` each require the corresponding role; all `on_*` require `implement`. Both ends must advertise their receiving action. `profiles` contains `core`, [assurance-v1](../profiles/assurance/README.md), or both. Include a nonempty `bundleModes` only and always when advertising `assurance-v1`. Both endpoints must support the selected profile and delivery mode.
* The issuing authority verifies organisational identity, accreditation, programme mandates, role restrictions, delegations, control of keys and conflicts before signing a snapshot. Each `Credential` binds one method to one party, key, `mandateId`, role subset and optionally a named delegate. The delegate signs for that party only. The programme must check the mandate's permitted jurisdictions, methods and activities; the SDK checks membership, role and time. No transitive delegation. Do not infer legal accreditation from a TLS certificate or a discovery offer.
* Authorise only when both signature time and trusted observation time lie in `[validFrom, validUntil)` and strictly before `revokedAt` if present. Use current time for live decisions. Allow at most 60 seconds of future proof skew. Rotate by adding a fresh key under a fresh method, then retire the previous method. Never recycle IDs. Keep historical credentials, revocation cutoffs, signed directories, receipts and independently timestamped checkpoints. `Directory.record` accepts an optional historical observation time only for an audit backed by trustworthy evidence of receipt. A self-asserted creation time alone cannot establish historical validity. A historical proof never overrides a current suspension or withdrawal.
* Discover with `GET /.well-known/open-dmrv` only at the configured origin. Verify signed `Capabilities` against the directory, including party, agent, origin, ordered actions and profiles, current methods, media and wire version. Require issuance within five minutes, proof time within one minute of issuance, and a live signature from an advertised method. Deployments can require mTLS even for discovery. The reference advertises 30 days of duplicate receipt retention.

**Identity choice.** Conventional X.509 PKI provides broadly interoperable HTTPS and client authentication on Python, Node and REST stacks. The separately signed directory supplies application roles, mandates and historical proof keys that TLS alone cannot express. DIDs would require agreement on methods, resolver availability and historical resolution; Verifiable Credentials would require issuer, status, presentation and disclosure profiles. Neither alone establishes verifier independence or accreditation. Deployments may use either as onboarding evidence, with explicit mapping to directory entries. This release defines no DID resolver, VC verification profile or blockchain requirement. Authority selection is a governance decision per network.

## 2. HTTP and proof binding

Use TLS 1.2 or later, validate trust chain, expiry and DNS/IP subject alternative names. Where supplied, also pin `tlsFingerprint = "sha256:" + lowercase hex SHA-256(DER leaf certificate)`. The lab uses both client and server authentication. A bearer deployment must independently validate issuer, audience, expiration, scopes and party binding at the ingress. Never derive the authenticated peer from an untrusted header or body. Restrict reverse proxy access and strip externally supplied identity headers. Never log credentials or request bodies.

Send exact RFC 8785 canonical UTF-8 JSON, without duplicate keys, BOM, whitespace padding or trailing newline. Reject ambiguous data, unsafe integers, payloads over 1 MiB or nesting deeper than 48 (root depth zero). Limit core receipts to 64 KiB. Use the [core proof algorithm](../v0.1.0/README.md#proofs-and-references). Do not accept compression or ambiguous HTTP framing in the lab. Enforce rate limits, request deadlines, connection limits and storage quotas at a production gateway.

1. POST requests to the provider's pinned origin plus `/{action}` and callbacks to the [authorised URL](#callback-routing) in the signed request. Use the core media type and `Idempotency-Key: <context.messageId>`. Verify the route, sender, channel identity, local receiver, both agents and roles, business domain, subject order, proof domain, credential and `authentication` proof with the message ID as challenge. Reverse sender and receiver for callbacks. Use UTC timestamps ending in `Z` at millisecond precision; proof creation and context timestamp must agree within 60 seconds. Reject reversed inclusive dates.
2. A new incoming message may be at most 24 hours old or 60 seconds ahead. New local submissions may be at most five minutes old. Atomically persist ID, whole signed message digest, packet, work and signed receipt before returning `202` (request) or `200` (callback). Return the original receipt for an authenticated identical retry. A different packet under an existing ID is `409 CONFLICTING_MESSAGE`. Never trigger a second business effect. Verify receipt signature, receiving party and role, digest, message ID, status and proof/receipt time agreement within 60 seconds. A NACK carries the mapped status and `application/json`; it does not constitute a business decision.
3. The provider independently reviews work. A completed decision uses a signed result, including negative results where defined. An inability or refusal to perform the service uses a signed `failed` callback with an error. A participant explicitly dispatches each callback with a fresh ID. Enforce one terminal callback per request, matching `correlationId`, transaction, profile, domain, activity, ordered subjects and reversed identities. Reject unsolicited or second callbacks. Authenticate the outer packet and each result proof under the requested role. Bind result issuer and activity; apply the following checks:

| Action | Required result checks |
|---|---|
| register | One result per submitted object, in order; same object ID; reservation rules below. |
| monitor | Same registration reference, subjects and requested observation window. |
| report | Same evidence references and subjects, offered methodology/version and requested claim type. |
| verify | Same claim and verification scope. `independentOf` includes the implementor and all actual monitors and reporters. Check their organisations against the verifier using the trusted roster. |
| attest | Same claim and verification result. Check the resolved verification is current, independent and acceptable before endorsement. |

4. Resolve referenced objects at the issuer's trusted origin under access control. Check record type, ID, digest, issuer, signatures, status, prior decisions, dates, actual participants and programme rules before acting. The application supplies the resource resolver and business checks. The SDK cannot infer the full supply chain from a reference. Enforce lifecycle ordering in the application; unrelated transactions may proceed concurrently. A replacement after a signed failure uses a different eligible provider, a new message ID and the same transaction, activity, subjects and request body. Review permissions first. Never reassign a request merely because its ACK was lost.
5. Delivery is at least once. The reference uses a 60-second exclusive delivery lease, 15-second HTTP timeout (socket timeout in Python), maximum 12 attempts and a 24-hour retry window. Retry transport failures and HTTP 408/429/500/502/503/504 with exponential jitter starting at 0.5–1 s, capped at 900 s. Respect a longer `retryAfterSeconds` within the window. Reclaim expired leases. Preserve signed bytes. Record permanent failures for manual investigation. An early valid callback closes a request even if its receipt is outstanding. `waiting` means ACK received; flag unresolved work after 24 hours. Reconcile both parties' message IDs, digests, receipts and callback status before retrying failed work. After expiry require a fresh signed request and explicit business reconciliation.

### Callback routing

The requester operates its callback service. The network authority must verify its control of every proposed origin, review the allowed paths and sign them in the requester's directory entry. Example entry:

```json
{
  "partyId": "implementer",
  "agentId": "implementer-api",
  "organizationId": "farm-group",
  "baseUrl": "https://farm.example",
  "roles": ["implement"],
  "actions": ["on_register", "on_monitor", "on_report", "on_verify", "on_attest"],
  "profiles": ["core"],
  "callbackEndpoints": {
    "on_verify": [
      "https://farm.example/dmrv/v1/on_verify",
      "https://hooks.example/project-42/on_verify"
    ]
  }
}
```

1. For each request verb `V`, use the requester's `callbackEndpoints["on_" + V]` if present. This ordered list of 1–32 distinct URLs **replaces** the implicit route. Only advertised callbacks are eligible. Without a list the sole permitted URL is `baseUrl + "/on_" + V`. Select an exact member per request, defaulting to the first. In this example, registration still returns to `https://farm.example/on_register`.
2. Always put the selected URL in `context.callbackUri` before signing. The provider independently checks exact, case-sensitive membership before acknowledging. Reject an unauthorised selection with `400 CALLBACK_URI_INVALID`. Invalid envelope syntax can fail schema validation first. A request signed for another route must never be rewritten.
3. To return a decision or failure, load the original signed request by `correlationId`, verify its proof, identities and current authorisation, and POST the signed `on_V` envelope to that exact URL. Use the callback's own message ID as `Idempotency-Key`. Check the actual listener origin and raw path against the correlated request **before** storing a callback or replaying a receipt. Return a signed `200` receipt. Keep the default `/on_V` operation's media type, envelope and response contract even when the path differs. The OpenAPI callback expression is `{$request.body#/context/callbackUri}`.
4. Retry and provider replacement preserve the selected URI. Changing the directory default cannot reroute pending work. Keep existing routes authorised while draining queued deliveries. If authority is withdrawn, stop delivery and reconcile explicitly. A failed destination never authorises trying the next URL.

**URL and TLS constraints.** Use a canonical HTTPS origin as defined above and one or more slash-separated nonempty path segments containing only `A-Z a-z 0-9 . _ ~ -`; maximum URL length 512. Reject `.` and `..` segments, escaping, query strings, fragments, trailing slashes, credentials, and redirects. Reserve the first segments `.well-known`, `scope`, `participation` and `evidence` and the exact paths of other core actions. Use a trusted listener configuration; never infer the public origin from untrusted forwarded headers. Keep secrets and personal data out of these public routes.

An origin belongs to exactly one party, including additional origins. Require mutual TLS on a different origin, including a different port. Never forward a bearer token there. Check CA and hostname and apply the party's `tlsFingerprint` when provided. A separate server leaf can instead be pinned in the optional `callbackTlsFingerprints` map keyed by the exact additional origin, e.g. `https://hooks.example`. Each value uses the same SHA-256 format as `tlsFingerprint`. Reject unused origins and pins shared across parties. These extra pins authenticate servers only; they do not grant client identity or signing authority.

Upgrade all readers of the signed directory before adding optional routing fields. Older closed schemas reject unknown fields. Directories without these fields keep their previous behaviour. See the [FastAPI and Express trial](../../examples/callbacks/README.md).

## 3. Consent and disclosure

Use opaque subject aliases. Store raw evidence at its custodian. Register an immutable `AssetPolicy` locally from an independently established controller relationship. Scope each asset to **one** subject, controller, period, original byte digest and `deleteAfter`. Separate multi-party assets into authorised views before registration. For higher privacy, partition files and minimise each disclosed view. Never accept a controller's self-assertion as evidence of land rights.

All supporting POSTs use `application/json`. Authenticate the transport peer. No additional core actions are introduced.

1. A `controller` sends `Consent` to `/evidence/consents` signed with `assertionMethod`. Scope is `(assetId, periodId, subject, expectedDigest, custodian, requester, role, purpose)`. Start at revision 1, increase by one, allow exact duplicate delivery only. A grant expires no later than the asset deadline. A withdrawal immediately invalidates outstanding grants once committed. Return 200 and the exact signed consent.
2. The named requester sends `EvidenceRequest` to `/evidence/access-grants`, with `authentication` proof challenged by its unique `id`. Require a fresh proof within 60 seconds, live role and matching current grant decision. Return 201 and a single-use `EvidenceGrant` signed for `capabilityDelegation` by the custodian, binding request digest, consent digest, entire scope, unique grant ID and expiry within 120 seconds and the consent deadline. An identical retry may recover the same unused grant.
3. The same authenticated requester POSTs that grant to `/evidence/read`. Revalidate all permissions, proofs, expiry and current consent digest, then atomically consume the grant before releasing bytes. A later regrant cannot revive it. Return 200 `application/octet-stream` and verify the raw SHA-256 digest at both ends. On a lost download request a fresh grant. The example adapter caps bytes at 1 MiB; use a separately agreed protected transfer profile for larger files.
4. Schedule `Vault.purge` with an idempotent byte-deletion function returning true only after deletion. Each call handles up to 100 expired assets, removes associated authorisations and retains a hashed tombstone. Access stops at expiry even if deletion fails. Cover replicas, database journals, logs, backups, delivered copies and statutory holds in the operator's retention policy. Consent cannot recall bytes already disclosed.

## 4. Competing registrations

When `authorities` is nonempty, every accepted registration (including conditional acceptance) must carry a signed `reservationRequest` and `reservation` in its `RegistrationResult`. Bind the submitted `object.scope` to `ClaimScope` and its ordered `subjects` to context. Assign exactly one trusted coordinator per namespace. Registries must establish the correct namespace, parcel aliases, equivalent outcome profile codes and dates independently of the applicant. Use the same stable opaque aliases for a given namespace across registries. A network with no configured authority has **no** reservation guarantee.

* The registry signs `ReservationRequest` for `assertionMethod`, `operation: reserve`, no `previous`, `applicationDigest` of the whole signed registration request and the exact scope. POST `/scope/reservations` to the designated coordinator. New operations require proof freshness within 60 seconds. Persist operation IDs and replay the same result for identical retries. Reject changed content.
* In one serialisable transaction compare every subject × profile pair in the namespace. Conflict means an equal pair with `existing.start <= requested.end` and `existing.end >= requested.start`. Reserve all or none. Return 200 with a signed `Reservation` binding request ID, request digest and `reserved` or `conflict`. Withhold the competing project, other applicant, farmer records and geometry. The coordinator still sees aliases, profiles, dates and registry identity. Limit probing and audit requests.
* Return a signed `rejected` registration result on conflict. When attaching a reservation to a rejection, include both signed records and require `conflict`. An independent policy rejection may omit the pair. A completed rejection is distinct from declining to perform the service.
* `confirm` and `release` use fresh signed IDs, `previous` equal to the original reservation ID and identical registry, scope and application digest. Require `active` on a fresh confirmation before downstream reliance. Release only after independently establishing that the registration is no longer eligible. Expect `released` or `inactive`. Old receipts remain historical. Holds do not auto-expire: reconcile abandoned holds with the owning registry. Fail closed if coordination is unavailable. Never run independent writable coordinator replicas for the same namespace.

This approach provides atomic exclusion for agreed identifiers. It does not match arbitrary overlapping geometries, prove land ownership, hide aliases from the coordinator or detect equivalent methods without an agreed mapping. The coordinator stores reservations, not project dossiers.

## 5. Operating the SDKs

Use Node 24 for `@open-dmrv/sdk/network` (built-in SQLite) or Python 3.11+ with SQLite 3.38+ and JSON support. Both packages carry schemas and [the same reference SQL](store.sql). SQLite is an implementation choice. Use a private local disk with reliable locking, backups, access control and encryption. Each party gets its own store. Keep the issuance key offline and protect service keys with an appropriate key management system.

| Task | TypeScript / Node | Python (`open_dmrv`) |
|---|---|---|
| Verify roster and pin serial | `new Directory(doc, anchor, localId, minimumSerial)` | `network.Directory(doc, anchor, local_id, minimum_serial)` |
| Open participant state | `new Store(path, directory)` | `state.Store(path, directory)` |
| Create mailbox | `new Exchange(store, signer)` | `delivery.Exchange(store, signer)` |
| Typed submissions | `new Client(exchange)` | `client.Client(exchange)` |
| Review and answer | `new Provider(exchange)` | `client.Provider(exchange)` |
| Present / verify history | `assuranceBundle`, `validateChain` | `assurance.assurance_bundle`, `assurance.validate_chain` |
| Authenticate ingress | `handle(exchange, input, adapters)` | `rest.handle(exchange, method, path, peer, body, ...)` |
| Send next due item | `await deliver(exchange, credentials)` | `rest.deliver(exchange, credentials)` |
| Validate discovery | `await httpsCall(directory, party, '/.well-known/open-dmrv', undefined, tls)` | `rest.https_call(directory, party, rest.DISCOVERY, **tls)` |
| Evidence / conflict | `Vault`, `reserve`, `verifyReservation` | `evidence.Vault`, `reservations.reserve`, `reservations.verify_reservation` |

The ingress `peer` comes from verified transport middleware. Node takes TLS PEM strings or buffers, Python takes file paths. The credentials callback receives the pinned recipient party ID. Schedule `deliver` continuously with bounded concurrency. Use `inbox()` to review up to 100 pending packets; `enqueue(callback(...))` records a manual decision, and `consume(callbackId)` marks a received callback processed. Make application effects idempotent before consuming. `status`, `problems`, `retry` and `replace` are local operator functions. Keep them off public routes.

`store.audit(previousCheckpoint)` verifies the local sequence and hash chain. Export the returned sequence and fingerprint to independent signed, timestamped, append-only storage. A local chain alone cannot detect a privileged rewrite or truncation without a trusted checkpoint. Protect the database separately; the chain covers logged events, not every byte of application state.

The [LAN exercise](LAN.md) provides runnable reference services. These are private lab hosts. Formal conformance, independent security review, production infrastructure, institutional accreditation, multi-device testing and capacity validation remain separate deployment work.
