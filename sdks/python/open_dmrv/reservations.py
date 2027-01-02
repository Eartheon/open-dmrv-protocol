from . import assert_reply, callback, digest, sign
from .network import check, now, require, timestamp


def decline(request, reason, signer):
    require(
        isinstance(reason, str) and len(reason.strip()) >= 3 and len(reason) <= 500,
        "INVALID_CONTEXT",
    )
    return callback(
        request,
        {
            "status": "failed",
            "error": {"code": "ACCESS_DENIED", "message": reason.strip()},
        },
        signer,
    )


def assert_result(directory, request, reply):
    assert_reply(request, reply)
    c, m, r = request["context"], request["message"], reply["message"]
    if r["status"] == "failed":
        return
    action = c["action"]

    def same(a, b):
        require(digest(a) == digest(b), "INVALID_CONTEXT")

    results = r.get("registrationResults") or [
        next(
            r[k]
            for k in ("evidenceManifest", "claim", "verificationResult", "attestation")
            if k in r
        )
    ]
    if action == "register":
        require(len(results) == len(m["registrations"]), "INVALID_CONTEXT")
    for index, doc in enumerate(results):
        directory.record(doc, c["receiver"]["partyId"], action)
        same(doc["activityId"], c["activityId"])
        if action == "register":
            obj = m["registrations"][index]["object"]
            same(doc["objectId"], obj["id"])
            rejected = doc["status"] == "rejected"
            if "reservation" in doc or "reservationRequest" in doc or (
                not rejected and directory.network.requires_reservation
            ):
                q = doc.get("reservationRequest")
                require(
                    isinstance(q, dict)
                    and q.get("operation") == "reserve"
                    and q.get("issuer") == doc["issuer"]
                    and q.get("applicationDigest") == digest(request)
                    and isinstance(doc.get("reservation"), dict)
                    and doc["reservation"].get("decision")
                    == ("conflict" if rejected else "reserved")
                )
                verify_reservation(directory, q, doc["reservation"])
                same(q["scope"], check("ClaimScope", obj.get("scope")))
                same(q["scope"]["subjects"], c["subjects"])
        elif action == "monitor":
            same(doc["registration"], m["registration"])
            same(doc["subjects"], c["subjects"])
            same(doc["temporal"], m["observationRequest"]["temporal"])
        elif action == "report":
            same(doc["evidence"], m["evidence"])
            same(doc["subject"]["ids"], c["subjects"])
            require(any(t in doc["type"] for t in m["claimTypes"]), "INVALID_CONTEXT")
            require(
                doc["methodologyReference"] in m["methodologies"], "INVALID_CONTEXT"
            )
        elif action == "verify":
            same(doc["claim"], m["claim"])
            same(doc["verificationScope"], m["verificationScope"])
            require(
                c["sender"]["partyId"] in doc["independentOf"],
                "INDEPENDENCE_REQUIREMENT_FAILED",
            )
            directory.independent(doc["issuer"], doc["independentOf"])
        elif action == "attest":
            same(doc["claim"], m["claim"])
            same(doc["verificationResult"], m["verificationResult"])
        if "temporal" in doc:
            require(
                doc["temporal"]["start"] <= doc["temporal"]["end"], "INVALID_CONTEXT"
            )


def _validate(directory, req, peer):
    check("ReservationRequest", req)
    scope = req["scope"]
    require(
        peer == req["issuer"]
        and directory.network.coordinator(scope["namespace"]) == req["coordinator"]
    )
    directory.record(req, peer, "register")
    require(
        scope["start"] <= scope["end"]
        and (req["operation"] == "reserve") == ("previous" not in req),
        "INVALID_CONTEXT",
    )


def verify_reservation(directory, req, result):
    _validate(directory, req, req["issuer"])
    directory.record(check("Reservation", result), req["coordinator"], "coordinator")
    options = {
        "reserve": ("reserved", "conflict"),
        "confirm": ("active", "inactive"),
        "release": ("released", "inactive"),
    }
    require(
        result["id"] == req["id"]
        and result["requestDigest"] == digest(req)
        and result["decision"] in options[req["operation"]],
        "INVALID_CONTEXT",
    )
    return result


def reserve(store, req, peer, signer):
    d = store.directory
    _validate(d, req, peer)
    require(req["coordinator"] == store.id)
    with store.transaction():
        key = req["id"]
        prior = store.get("scope", key)
        if prior:
            require(
                prior["result"]["requestDigest"] == digest(req), "CONFLICTING_MESSAGE"
            )
            return prior["result"]
        require(
            abs(now() - timestamp(req["proof"]["created"])) <= 60000, "INVALID_CONTEXT"
        )
        db = store.db
        scope = req["scope"]
        binding = digest([req["applicationDigest"], scope])
        if req["operation"] == "reserve":
            rows = [
                (scope["namespace"], sub, p, scope["start"], scope["end"], key)
                for sub in scope["subjects"]
                for p in scope["profiles"]
            ]
            overlaps = any(
                db.execute(
                    "SELECT 1 FROM dmrv_holds WHERE namespace=? AND subject=? AND profile=? AND start<=? AND end>=? LIMIT 1",
                    (*row[:3], row[4], row[3]),
                ).fetchone()
                for row in rows
            )
            decision = "conflict" if overlaps else "reserved"
            if not overlaps:
                db.executemany("INSERT INTO dmrv_holds VALUES (?,?,?,?,?,?)", rows)
        else:
            old = store.get("scope", req["previous"])
            require(
                old
                and old["result"]["decision"] == "reserved"
                and old["issuer"] == peer
                and old["binding"] == binding
            )
            active = db.execute(
                "SELECT 1 FROM dmrv_holds WHERE reservation=? LIMIT 1",
                (req["previous"],),
            ).fetchone()
            decision = "active" if active else "inactive"
            if active and req["operation"] == "release":
                db.execute(
                    "DELETE FROM dmrv_holds WHERE reservation=?", (req["previous"],)
                )
                decision = "released"
        result = sign(
            {
                "type": "Reservation",
                "issuer": store.id,
                "id": key,
                "requestDigest": digest(req),
                "decision": decision,
            },
            **signer,
        )
        verify_reservation(d, req, result)
        store.put("scope", key, {"issuer": peer, "binding": binding, "result": result})
        store.log("scope:" + decision, result)
        return result
