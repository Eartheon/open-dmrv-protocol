# ONCM registration decisions · optional 0.1.0 profile

Use the combined [JSON Schema](schema.json) or [OpenAPI 3.1](openapi.json) with the base 0.1.0 implementer guide. This extension adds no actions. The two participants must agree on `context.profile: "oncm-registration"` and `domain: "carbon:pilot"` for `register` and `on_register`. Other pilot exchanges use `oncm-pilot`. The original `core` and `oncm-pilot` definitions are preserved. Both SDKs accept the combined contract.

## Exchange

`Registry_register` carries one activity and the same signed plan snapshot as `Pilot_register`. The plan records `application.revision` starting at 1. A revised plan carries the previous period ID and digest, previous decision reference if any, revision reason, and flags for reconsideration (`appeal`) and confirmation of reduced scope (`confirmed`). Use a fresh transaction ID and fresh authorisations for each revision. Keep the project ID. The pilot's `period.previous` links consecutive monitoring reports separately.

Send a signed 202 ACK upon receipt. The registry evaluates the submitted version against its current programme policy. It signs a `RegistryDecision` and sends it as the sole member of `message.registrationResults` in `Registry_on_register` with `message.status: "completed"`. A rejection is a completed business decision. Reserve `failed` for processing failures. Each callback has its own message ID, the original request's `correlationId` binding and a signed 200 ACK.

| `decision` | Record type | Record `status` | Effect |
| --- | --- | --- | --- |
| `under_review` | RegistrationReview | absent | One interim notice allowed. Leave the request open for one final decision with the same correlation ID. |
| `accepted` | RegistrationResult | `accepted` | Exact approved plan may proceed while active. |
| `partially_accepted` | RegistrationResult | `accepted_with_conditions` | Reserve only the offered subset. Require confirmation, fresh consent and acceptance of a new application before monitoring. |
| `changes_requested` | RegistrationResult | `rejected` | No approved scope. An amended application may be submitted. |
| `rejected` | RegistrationResult | `rejected` | No approved scope. A linked reconsideration request to the same registrar is a separate review. |

Persist the signed notice and final result separately. Ignore exact retries after returning their original receipts. Reject a different final decision for a completed request. `status` on a resolved resource describes the record's lifecycle; only an accepted decision with an active registration authorises work.

## Semantic validation

Verify the issuer, proofs, correlation, activity and period IDs, plan digest, participant roles and exact authorisation references. Verify the embedded `RegistryPolicy` against its issuer and match `policyVersion`. Retain the policy used at signing. `assessment.checkedOn` is the review date in India. Public findings identify affected `{site, profile}` pairs, with `cells` describing individual eligibility. `matches` gives conflicting registry scopes; a finding applies only to the intersection of dates, parcels and profiles. Treat these synthetic details as sensitive in a real deployment.

Check that full acceptance covers the entire plan, partial acceptance is a strict nonempty subset, and all other decisions have empty `approvedScope`. Recheck mandatory rules on the actual subset, including duration, area and overlaps. Each approved profile applies to all approved parcels. Use separate applications for different sets of profiles. The registry may decline an otherwise eligible project. The signed `reasonCode`, `reason`, `reviewRoute` and `resubmissionAllowed` explain the decision. Internal review recommendations stay with the registrar.

Schema validation alone cannot establish eligibility, consent, identity, active status or reservation exclusivity. The pilot coordinates the reservation with a single implementor and two simulated registries. Its auxiliary policy, consent and reservation services are sandbox conventions.
