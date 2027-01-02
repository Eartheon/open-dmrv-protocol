"""Validate the signed history of an authenticated assurance-v1 request."""

from . import digest
from .network import check, now, require, timestamp
from .reservations import verify_reservation

ROLES = {
    "Activity": "implement",
    "Participation": "controller",
    "RegistrationResult": "register",
    "EvidenceManifest": "monitor",
    "Claim": "report",
    "DeveloperDeclaration": "implement",
    "VerificationResult": "verify",
    "Attestation": "attest",
}


def kind(r):
    return "Claim" if isinstance(r["type"], list) else r["type"]


def reference(record):
    return {"id": record["id"], "digest": digest(record)}


def assurance_bundle(records, mode="hybrid", omit=()):
    entries = []
    for record in records:
        entry = {
            "kind": kind(record),
            "issuer": record["issuer"],
            "reference": reference(record),
        }
        if mode != "referenced" and record["id"] not in omit:
            entry["record"] = record
        entries.append(entry)
    return check(
        "AssuranceBundle", {"type": "AssuranceBundle", "mode": mode, "entries": entries}
    )


def basis(bundle):
    return digest(
        [{k: e[k] for k in ("issuer", "kind", "reference")} for e in bundle["entries"]]
    )


def _same(a, b):
    require(digest(a) == digest(b), "DIGEST_MISMATCH")


def _valid(value):
    require(value, "INVALID_CONTEXT")


def revision_history(directory, record, resolve=None):
    history, ids = [], set()
    r = record
    while True:
        check("AssuranceRecord", r)
        require(len(history) < 32 and r["id"] not in ids, "CONFLICTING_REVISION")
        ids.add(r["id"])
        directory.record(r, record["issuer"], ROLES[kind(record)])
        _valid(
            abs(timestamp(r["issuedAt"]) - timestamp(r["proof"]["created"])) <= 60000
        )
        _valid(
            kind(r) == kind(record)
            and r.get("activityId") == record.get("activityId")
            and r.get("periodId") == record.get("periodId")
        )
        if history:
            _valid(timestamp(r["issuedAt"]) <= timestamp(history[-1]["issuedAt"]))
        history.append(r)
        if "revisionOf" not in r:
            return history
        ref = {"id": r["revisionOf"], "digest": r["supersedes"]}
        r = resolve and resolve(
            {"issuer": r["issuer"], "kind": kind(r), "reference": ref}
        )
        require(r, "OBJECT_NOT_FOUND")
        _same(reference(r), ref)


def validate_chain(
    directory, request, *, resolve=None, status=None, require_active=False, reply=None
):
    c, m = check("Envelope", request)["context"], request["message"]
    _valid(c["profile"] == "assurance-v1" and "correlationId" not in c)
    mode, entries = m["assurance"]["mode"], m["assurance"]["entries"]
    stage = ("register", "monitor", "report", "verify", "attest").index(c["action"])
    docs, ids, prior = [], set(), 0
    for e in entries:
        _valid(mode == "hybrid" or (mode == "embedded") == ("record" in e))
        r = e.get("record") or (resolve and resolve(e))
        require(r, "OBJECT_NOT_FOUND")
        check("AssuranceRecord", r)
        _same(reference(r), e["reference"])
        _valid(
            r["id"] not in ids
            and kind(r) == e["kind"]
            and r["issuer"] == e["issuer"]
            and r.get("periodId") == c["transactionId"]
        )
        ids.add(r["id"])
        revision_history(directory, r, resolve)
        issued = timestamp(r["issuedAt"])
        # Controllers sign the activity independently, in any order.
        prerequisite = (
            timestamp(docs[0]["issuedAt"])
            if kind(r) == "Participation" and docs
            else prior
        )
        _valid(
            abs(issued - timestamp(r["proof"]["created"])) <= 60000
            and prerequisite - 60000 <= issued <= timestamp(c["timestamp"]) + 60000
        )
        prior = max(prior, issued)
        if kind(r) != "DeveloperDeclaration":
            _same(r["activityId"], c["activityId"])
        if kind(r) not in ("Activity", "Participation", "DeveloperDeclaration"):
            _same(r.get("basis"), basis({"entries": entries[: len(docs)]}))
        docs.append(r)
    a = docs[0]
    _valid(
        kind(a) == "Activity"
        and a["id"] == c["activityId"]
        and a["issuer"] == c["sender"]["partyId"]
        and a["scope"]["start"] <= a["scope"]["end"]
    )
    _same(a["scope"]["subjects"], c["subjects"])
    n = len(c["subjects"])
    _valid(len(a["controllers"]) == n and len(docs) == 1 + n + (0, 1, 2, 4, 5)[stage])
    for i, subject in enumerate(c["subjects"]):
        p = docs[i + 1]
        _valid(
            kind(p) == "Participation"
            and p["subject"] == subject
            and p["issuer"] == a["controllers"][i]
            and timestamp(p["expiresAt"]) > now()
        )
        _same(p["activity"], reference(a))
    tail = docs[n + 1 :]
    _valid([kind(r) for r in tail] == list(ROLES)[2 : 2 + len(tail)])
    registration, manifest, claim, declaration, verification = tail + [None] * (
        5 - len(tail)
    )
    period = {k: a["scope"][k] for k in ("start", "end")}
    if not stage:
        _same(
            m["registrations"],
            [{"kind": "Activity", "object": {"id": a["id"], "scope": a["scope"]}}],
        )
    if registration:
        _valid(
            registration["status"] == "accepted" and registration["objectId"] == a["id"]
        )
        if directory.network.requires_reservation or "reservation" in registration:
            q = registration.get("reservationRequest")
            _valid(
                q
                and q["operation"] == "reserve"
                and q["issuer"] == registration["issuer"]
                and registration["reservation"]["decision"] == "reserved"
            )
            _same(q["scope"], a["scope"])
            verify_reservation(directory, q, registration["reservation"])
        if stage == 1:
            _same(m["registration"], reference(registration))
            _same(m["observationRequest"]["temporal"], period)
    if manifest:
        _same(manifest["registration"], reference(registration))
        _same(manifest["subjects"], c["subjects"])
        _same(manifest["temporal"], period)
        if stage == 2:
            _same(m["evidence"], [reference(manifest)])
    producers = []
    if claim:
        producers = [a["issuer"], manifest["issuer"], claim["issuer"]]
        _same(claim["evidence"], [reference(manifest)])
        _same(claim["subject"]["ids"], c["subjects"])
        _same(claim["temporal"], period)
        _valid(declaration["issuer"] == a["issuer"])
        _same(declaration["report"], reference(claim))
        _same(m["claim"], reference(claim))
        directory.independent(
            verification["issuer"] if verification else c["receiver"]["partyId"],
            producers,
        )
    if verification:
        _same(verification["claim"], reference(claim))
        _same(m["verificationResult"], reference(verification))
        _valid(
            verification["outcome"] in ("verified", "verified_with_qualifications")
            and set(producers) <= set(verification["independentOf"])
        )
        directory.independent(verification["issuer"], verification["independentOf"])
    if reply and reply["message"]["status"] == "completed":
        res = reply["message"]
        out = (
            res["registrationResults"][0]
            if not stage
            else res[
                ("", "evidenceManifest", "claim", "verificationResult", "attestation")[
                    stage
                ]
            ]
        )
        _valid(
            out.get("periodId") == c["transactionId"]
            and out["id"] not in ids
            and max(prior, timestamp(c["timestamp"])) - 60000
            <= timestamp(out["issuedAt"])
            <= timestamp(reply["context"]["timestamp"]) + 60000
        )
        _same(out.get("basis"), basis(m["assurance"]))
        revision_history(directory, out, resolve)
        if stage == 2:
            _same(out["temporal"], period)
        if stage == 3:
            _valid(set(producers) <= set(out["independentOf"]))
        if stage == 4 and verification["outcome"] == "verified_with_qualifications":
            _valid(out["decision"] != "endorsed")
    if require_active:
        for r in docs:
            state = status and status(r)
            require(state, "OBJECT_NOT_FOUND")
            directory.record(check("Status", state), r["issuer"], ROLES[kind(r)])
            at = now()
            require(
                "supersededBy" not in state
                and ("revokedAt" not in state or timestamp(state["revokedAt"]) > at),
                "RESOURCE_WITHDRAWN",
            )
            require(
                state["status"] == "active"
                and state["objectId"] == r["id"]
                and state["objectType"] == kind(r)
                and timestamp(state["effectiveFrom"]) <= at
                and (
                    "effectiveUntil" not in state
                    or timestamp(state["effectiveUntil"]) > at
                )
                and abs(at - timestamp(state["proof"]["created"])) <= 60000,
                "RESOURCE_WITHDRAWN",
            )
    return docs
