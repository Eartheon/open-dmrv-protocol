"""Synthetic temperature exercise; all controls run at the local party."""

import json
import re
import subprocess
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

import open_dmrv as sdk
from open_dmrv.assurance import assurance_bundle, kind, reference, validate_chain
from open_dmrv.client import FIELDS, Client, Provider, Target
from open_dmrv.delivery import verify_receipt
from open_dmrv.evidence import SCOPE, Vault
from open_dmrv.network import check, now, require
from open_dmrv.reservations import assert_result
from open_dmrv.rest import decode, https_call

VERBS = list(FIELDS)
METHOD = {"id": "urn:example:synthetic-temperature", "version": "1"}
LIMITATION = "Synthetic observations. No scientific or regulatory assurance."


def scan(store, category):
    return [
        json.loads(row[0])
        for row in store.db.execute(
            "SELECT body FROM dmrv_state WHERE category=? ORDER BY id", (category,)
        )
    ]


def issue(p, doc):
    signed = sdk.sign({**doc, "issuer": p.party, "issuedAt": sdk._now()}, **p.signer)
    check("AssuranceRecord", signed)
    require(not p.store.get("issued", signed["id"]), "CONFLICTING_REVISION")
    p.store.put("issued", signed["id"], signed)
    p.store.log("issued:" + kind(signed), signed)
    return signed


def lookup(p, collection, key, peer):
    if collection != "status":
        return None
    require(
        set(p.network.peer(peer)["roles"]).intersection(VERBS + ["implement"]),
        "UNAUTHORISED_ROLE",
    )
    with p.store.transaction():
        r = p.store.get("issued", key)
        if not r:
            return None
        status = "withdrawn" if p.store.get("withdrawn", key) else "active"
    if kind(r) == "Participation" and r["expiresAt"] <= sdk._now():
        status = "expired"
    if kind(r) == "RegistrationResult" and r["status"] == "accepted":
        q = r["reservationRequest"]
        confirm = sdk.sign(
            {**q, "id": uuid4().urn, "operation": "confirm", "previous": q["id"]},
            **p.signer,
        )
        if (
            p.call(q["coordinator"], "/scope/reservations", confirm)["decision"]
            != "active"
        ):
            status = "withdrawn"
    return sdk.sign(
        {
            "objectId": key,
            "objectType": kind(r),
            "issuer": p.party,
            "status": status,
            "effectiveFrom": r["issuedAt"],
        },
        **p.signer,
    )


def participation(p, doc, peer):
    s = p.store
    with s.transaction():
        if doc["type"] == "Activity":
            require(
                doc["id"] == doc["activityId"]
                and len(doc["controllers"]) == len(doc["scope"]["subjects"])
                and p.party in doc["controllers"]
                and "controller" in p.network.peer(p.party)["roles"]
            )
            category, key = "invite", doc["id"]
        elif doc["type"] == "Participation":
            a = s.get("project", doc["activityId"])
            require(
                a
                and doc["periodId"] == a["periodId"]
                and reference(a) == doc["activity"]
                and doc["subject"] in a["scope"]["subjects"]
            )
            require(
                a["controllers"][a["scope"]["subjects"].index(doc["subject"])] == peer
            )
            category, key = "permission", sdk.digest([a["id"], doc["subject"]])
        else:
            matches = [
                r
                for r in scan(s, "issued")
                if r["type"] == "Participation"
                and r["periodId"] == doc["periodId"]
                and r["subject"] == doc["subject"]
                and not s.get("withdrawn", r["id"])
            ]
            require(
                matches and "custodian" in p.network.peer(doc["custodian"])["roles"]
            )
            category, key = "disclosure", sdk.digest([doc[k] for k in SCOPE])
            if s.get(category, key):
                return
        old = s.get(category, key)
        require(not old or old == doc, "CONFLICTING_REVISION")
        if not old:
            s.put(category, key, doc)
            s.log(category, doc)


def configure(p):
    def read(key):
        with p.store.transaction():
            data = p.store.get("bytes", key)
            require(data, "EVIDENCE_UNAVAILABLE")
            return data.encode()

    p.resources = {
        "resolve": lambda *args: lookup(p, *args),
        "participation": lambda *args: participation(p, *args),
        "read": read,
    }


def mail(s):
    rows = s.db.execute("SELECT * FROM dmrv_mail ORDER BY created,rowid")
    return [
        {
            **{
                k: row[k]
                for k in (
                    "id",
                    "direction",
                    "created",
                    "attempts",
                    "due",
                    "state",
                    "error",
                )
            },
            "packet": json.loads(row["packet"]),
            "receipt": json.loads(row["receipt"]) if row["receipt"] else None,
        }
        for row in rows
    ]


def project(s, a, messages):
    permissions = [
        s.get("permission", sdk.digest([a["id"], sub]))
        for sub in a["scope"]["subjects"]
    ]
    docs = [a, *filter(None, permissions)]
    stage = 0
    state = "ready" if all(permissions) else "permission"
    for item in messages:
        pkt = item["packet"]
        c, m = pkt["context"], pkt["message"]
        if c["transactionId"] != a["periodId"] or c["profile"] != "assurance-v1":
            continue
        if item["direction"] == "out":
            state = "waiting" if item["state"] != "dead" else "dead"
            continue
        if m["status"] == "failed":
            state = "refused"
            continue
        verb = c["action"][3:]
        doc = m[FIELDS[verb]]
        if verb == "register":
            doc = doc[0]
        docs.append(doc)
        stage += 1
        if (
            doc.get("status") == "rejected"
            or doc.get("outcome")
            in ("rejected", "unable_to_verify", "changes_requested")
            or doc.get("decision") == "declined"
        ):
            state = "rejected"
        elif stage == len(VERBS):
            state = "attested"
        else:
            state = "ready"
    declaration = s.get("declaration", a["id"])
    if declaration:
        docs.insert(
            next(i + 1 for i, r in enumerate(docs) if kind(r) == "Claim"), declaration
        )
    return {
        "activity": a,
        "records": docs,
        "digests": [sdk.digest(r) for r in docs],
        "stage": stage,
        "state": state,
        "next": VERBS[stage] if stage < len(VERBS) else None,
    }


def local_state(p):
    s = p.store
    with s.transaction():
        messages = mail(s)
        projects = [project(s, a, messages) for a in scan(s, "project")]
        invitations = [
            {
                "activity": a,
                "signed": s.get("signed", a["id"]),
                "withdrawn": s.get("revoked", a["id"]),
            }
            for a in scan(s, "invite")
        ]
        requests = []
        for doc in scan(s, "disclosure"):
            key = sdk.digest([doc[k] for k in SCOPE])
            requests.append(
                {"id": key, "request": doc, "consent": s.get("decision", key)}
            )
        logs = [
            json.loads(r[0])
            for r in s.db.execute(
                "SELECT entry FROM dmrv_log ORDER BY seq DESC LIMIT 30"
            )
        ]
        holds = [
            dict(row)
            for row in s.db.execute("SELECT * FROM dmrv_holds ORDER BY start LIMIT 100")
        ]
    return {
        "projects": projects,
        "mail": messages,
        "invitations": invitations,
        "disclosures": requests,
        "logs": logs,
        "holds": holds,
        "problems": p.exchange.problems(),
    }


def create(p, data):
    require("implement" in p.network.peer(p.party)["roles"])
    name = data["name"].strip()
    subjects = [sub.strip() for sub in data["subjects"].split(",")]
    require(
        0 < len(name) <= 160
        and all(re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", v) for v in subjects)
        and len(subjects) <= 12,
        "INVALID_CONTEXT",
    )
    controllers = data.get("controllers") or [data["controller"]] * len(subjects)
    require(
        len(controllers) == len(subjects)
        and all("controller" in p.network.peer(v)["roles"] for v in controllers)
    )
    first, last = date.fromisoformat(data["start"]), date.fromisoformat(data["end"])
    require(first <= last and (last - first).days <= 366, "INVALID_CONTEXT")
    scope = check(
        "ClaimScope",
        {
            "namespace": "land",
            "subjects": subjects,
            "profiles": ["TEMP"],
            "start": first.isoformat(),
            "end": last.isoformat(),
        },
    )
    key = uuid4().urn
    with p.store.transaction():
        a = issue(
            p,
            {
                "type": "Activity",
                "id": key,
                "activityId": key,
                "periodId": uuid4().urn,
                "name": name,
                "scope": scope,
                "controllers": controllers,
            },
        )
        p.store.put("project", key, a)
    invite(p, a)
    return {"id": key}


def invite(p, a):
    for party in set(a["controllers"]):
        p.call(party, "/participation/invitations", a)


def participate(p, key, withdraw):
    s = p.store
    with s.transaction():
        a = s.get("invite", key)
        require(a and not s.get("revoked", key))
        p.directory.record(a, a["issuer"], "implement")
        signed = s.get("signed", key)
        if withdraw:
            require(signed)
            for r in signed:
                s.put("withdrawn", r["id"], True)
            s.put("revoked", key, True)
            s.log("participation-withdrawn", key)
            return
        if not signed:
            expiry = (
                (datetime.now(UTC) + timedelta(hours=12))
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z")
            )
            signed = [
                issue(
                    p,
                    {
                        "id": uuid4().urn,
                        "type": "Participation",
                        "activityId": key,
                        "periodId": a["periodId"],
                        "subject": sub,
                        "activity": reference(a),
                        "expiresAt": expiry,
                    },
                )
                for sub, owner in zip(
                    a["scope"]["subjects"], a["controllers"], strict=True
                )
                if owner == p.party
            ]
            s.put("signed", key, signed)
    for r in signed:
        p.call(a["issuer"], "/participation/decisions", r)


def dispatch(p, data):
    s = p.store
    with s.transaction():
        a = s.get("project", data["id"])
        require(a, "OBJECT_NOT_FOUND")
        current = project(s, a, mail(s))
        action = current["next"]
        require(
            current["state"] in ("ready", "refused") and action == data["action"],
            "CONFLICTING_REVISION",
        )
        if current["state"] == "refused":
            prior = next(
                row
                for row in reversed(mail(s))
                if row["direction"] == "out"
                and row["packet"]["context"]["transactionId"] == a["periodId"]
            )
            require(
                data.get("callbackUri", prior["packet"]["context"]["callbackUri"])
                == prior["packet"]["context"]["callbackUri"],
                "CALLBACK_URI_INVALID",
            )
        callback_uri = p.network.endpoint(
            p.party, "on_" + action, data.get("callbackUri")
        )
        docs = current["records"]
        if action == "verify" and kind(docs[-1]) == "Claim":
            require(
                data.get("declare") == "yes"
                and data.get("claimDigest") == sdk.digest(docs[-1]),
                "DIGEST_MISMATCH",
            )
            declaration = issue(
                p,
                {
                    "type": "DeveloperDeclaration",
                    "id": uuid4().urn,
                    "periodId": a["periodId"],
                    "report": reference(docs[-1]),
                    "statement": "I approve this exact synthetic claim for independent review.",
                },
            )
            s.put("declaration", a["id"], declaration)
            docs.append(declaration)
    if current["state"] == "refused":
        return {"id": p.exchange.replace(prior["id"], data["provider"])}
    target = Target(
        provider=data["provider"],
        activity_id=a["id"],
        transaction_id=a["periodId"],
        subjects=a["scope"]["subjects"],
        assurance=assurance_bundle(docs),
    )
    client = Client(p.exchange)
    if action == "register":
        job = client.register(
            target,
            callback_uri=callback_uri,
            registrations=[
                {"kind": "Activity", "object": {"id": a["id"], "scope": a["scope"]}}
            ],
        )
    elif action == "monitor":
        job = client.monitor(
            target,
            callback_uri=callback_uri,
            registration=reference(docs[-1]),
            observation_request={
                "phenomena": ["temperature"],
                "spatial": {"subjects": target.subjects},
                "temporal": {k: a["scope"][k] for k in ("start", "end")},
            },
        )
    elif action == "report":
        job = client.report(
            target,
            callback_uri=callback_uri,
            evidence=[reference(docs[-1])],
            methodologies=[METHOD],
            claim_types=["ObservationClaim"],
        )
    elif action == "verify":
        job = client.verify(
            target,
            callback_uri=callback_uri,
            claim=reference(docs[-2]),
            verification_scope=["provenance", "evidenceIntegrity", "recalculation"],
        )
    else:
        job = client.attest(
            target,
            claim=reference(docs[-3]),
            verification_result=reference(docs[-1]),
            callback_uri=callback_uri,
        )
    return {"id": job.id}


def consent(p, key, decision):
    s = p.store
    with s.transaction():
        request = s.get("disclosure", key)
        require(request)
        prev = s.get("decision", key)
        pending = s.get("pending", key)
        if decision == "grant":
            require(
                any(
                    r["type"] == "Participation"
                    and r["periodId"] == request["periodId"]
                    and r["subject"] == request["subject"]
                    and not s.get("withdrawn", r["id"])
                    and r["expiresAt"] > sdk._now()
                    for r in scan(s, "issued")
                )
            )
        if not pending:
            pending = sdk.sign(
                {
                    **{k: request[k] for k in SCOPE},
                    "type": "Consent",
                    "issuer": p.party,
                    "revision": prev["revision"] + 1 if prev else 1,
                    "decision": decision,
                    "expiresAt": now() + 3600000,
                },
                **p.signer,
            )
            s.put("pending", key, pending)
        require(pending["decision"] == decision, "CONFLICTING_REVISION")
    p.call(pending["custodian"], "/evidence/consents", pending)
    with s.transaction():
        s.put("decision", key, pending)
        s.put("pending", key, None)
        s.log(decision, pending)


def calendar_months(period):
    first, last = (date.fromisoformat(period[k]) for k in ("start", "end"))
    count = 12 * (last.year - first.year) + last.month - first.month + 1
    require(1 <= count <= 13, "INVALID_CONTEXT")
    start = first.year * 12 + first.month - 1
    return [f"{m // 12:04d}-{m % 12 + 1:02d}" for m in range(start, start + count)]


def evidence(p, docs, role, ask=False):
    a = docs[0]
    manifest = next(r for r in docs if kind(r) == "EvidenceManifest")
    require(len(manifest["assets"]) == len(a["controllers"]), "INVALID_CONTEXT")
    readings = []
    for i, asset in enumerate(manifest["assets"]):
        custodian = asset["custodian"]
        key = uuid4().urn
        subject = a["scope"]["subjects"][i]
        request = sdk.sign(
            {
                "type": "EvidenceRequest",
                "id": key,
                "assetId": asset["id"],
                "periodId": a["periodId"],
                "expectedDigest": asset["digest"],
                "subject": subject,
                "requester": p.party,
                "role": role,
                "purpose": "temperature-review",
                "custodian": custodian,
            },
            **p.signer,
            purpose="authentication",
            challenge=key,
        )
        if ask:
            p.call(a["controllers"][i], "/participation/disclosures", request)
            continue
        code, grant = https_call(
            p.directory, custodian, "/evidence/access-grants", request, **p.credentials
        )
        require(code == 201, "ACCESS_SCOPE_INSUFFICIENT")
        raw = p.call(custodian, "/evidence/read", grant)
        doc = decode(raw)
        months = calendar_months(manifest["temporal"])
        require(
            isinstance(doc, dict)
            and doc.get("subject") == subject
            and doc.get("period") == a["periodId"]
            and len(raw) == asset["sizeBytes"]
            and doc.get("months") == months
            and isinstance(doc.get("celsius"), list)
            and len(doc["celsius"]) == len(months)
            and all(type(t) in (float, int) and -50 <= t <= 65 for t in doc["celsius"]),
            "DIGEST_MISMATCH",
        )
        readings.extend(doc["celsius"])
    return readings


def observe(p, docs, packet, temp):
    require(-50 <= temp <= 60, "INVALID_CONTEXT")
    a = docs[0]
    m = packet["message"]
    period = m["observationRequest"]["temporal"]
    months = calendar_months(period)
    require(
        len(a["controllers"]) <= 12 and "custodian" in p.network.peer(p.party)["roles"]
    )
    assets = []
    for i, subject in enumerate(a["scope"]["subjects"]):
        data = sdk.canonicalize(
            {
                "subject": subject,
                "period": a["periodId"],
                "months": months,
                "celsius": [
                    round(temp + i * 0.1 + j * 0.2, 2) for j in range(len(months))
                ],
            }
        )
        asset = {
            "id": uuid4().urn,
            "name": "observations.json",
            "mediaType": "application/json",
            "custodian": p.party,
            "sizeBytes": len(data),
            "digest": "sha256:" + sha256(data).hexdigest(),
            "accessService": "/evidence/access-grants",
        }
        Vault(p.store, p.signer).register(
            {
                "assetId": asset["id"],
                "periodId": a["periodId"],
                "subject": subject,
                "controller": a["controllers"][i],
                "expectedDigest": asset["digest"],
                "deleteAfter": now() + 86400000,
            }
        )
        with p.store.transaction():
            p.store.put("bytes", asset["id"], data.decode())
        assets.append(asset)
    return {
        "registration": m["registration"],
        "subjects": a["scope"]["subjects"],
        "temporal": period,
        "assets": assets,
        "limitations": [LIMITATION],
    }


def decide(ws, op, data):
    p = ws.p
    provider = Provider(p.exchange)
    packet = next(
        r for r in p.exchange.inbox() if r["context"]["messageId"] == data["id"]
    )
    c, m = packet["context"], packet["message"]
    action = c["action"]
    require(action in VERBS)
    p.directory.authenticate(packet)
    if op == "decline":
        return {"id": provider.decline(packet, data["reason"])}
    docs = validate_chain(p.directory, packet)
    require(
        docs[0]["scope"]["profiles"] == ["TEMP"]
        and docs[0]["scope"]["namespace"] == "land",
        "PROFILE_NOT_SUPPORTED",
    )
    if action == "monitor":
        require(
            m["observationRequest"]["phenomena"] == ["temperature"]
            and m["observationRequest"]["spatial"] == {"subjects": c["subjects"]},
            "INVALID_CONTEXT",
        )
    if action == "verify":
        require(
            m["verificationScope"]
            == ["provenance", "evidenceIntegrity", "recalculation"],
            "INVALID_CONTEXT",
        )
    if op == "ask":
        require(action in ("verify", "report"))
        evidence(p, docs, action, True)
        return {}
    statuses = {
        r["id"]: p.call(r["issuer"], "/status/" + quote(r["id"], safe="")) for r in docs
    }
    p.exchange.status_for = lambda r: statuses.get(r["id"])
    validate_chain(
        p.directory, packet, status=p.exchange.status_for, require_active=True
    )
    if action == "register":
        result = [
            {"objectId": c["activityId"], "status": "rejected"}
            if data.get("reject")
            else p.approve(packet, decision_only=True)
        ]
    elif action == "monitor":
        result = observe(p, docs, packet, float(data["temperature"]))
    elif action in ("report", "verify"):
        readings = evidence(p, docs, action)
        mean = round(sum(readings) / len(readings), 2)
        statement = {
            "predicate": "urn:example:temperature",
            "object": {"value": mean, "unit": "Cel", "observations": len(readings)},
        }
        if action == "report":
            result = {
                "type": ["Claim", "ObservationClaim"],
                "subject": {"type": "ParcelGroup", "ids": c["subjects"]},
                "temporal": docs[-1]["temporal"],
                "methodologyReference": METHOD,
                "statement": statement,
                "evidence": m["evidence"],
                "limitations": [LIMITATION],
            }
        else:
            require(
                docs[-2]["statement"] == statement
                and docs[-2]["methodologyReference"] == METHOD,
                "DIGEST_MISMATCH",
            )
            result = {
                "claim": m["claim"],
                "procedure": "urn:example:recompute-mean",
                "independentOf": list(
                    dict.fromkeys(
                        [docs[0]["issuer"], docs[-3]["issuer"], docs[-2]["issuer"]]
                    )
                ),
                "verificationScope": m["verificationScope"],
                "outcome": "rejected"
                if data.get("reject")
                else "verified_with_qualifications",
                "findings": [
                    {
                        "code": "SYNTHETIC",
                        "severity": "qualification",
                        "message": LIMITATION,
                    }
                ],
            }
    else:
        result = {
            "claim": m["claim"],
            "verificationResult": m["verificationResult"],
            "decision": "declined"
            if data.get("reject")
            else "endorsed_with_qualifications",
            "scope": LIMITATION,
        }
    if ws.engine == "node":
        out = subprocess.check_output(
            [
                "node",
                str(Path(__file__).with_name("node.mjs")),
                str(ws.home),
                str(ws.pub),
                str(ws.serial),
                "respond",
            ],
            input=sdk.canonicalize(
                {"id": data["id"], "result": result, "status": list(statuses.values())}
            ),
            timeout=20,
        )
        return {"id": out.decode().strip()}
    method = {
        "register": provider.respond_to_registration,
        "monitor": provider.respond_to_monitoring,
        "report": provider.respond_to_report,
        "verify": provider.respond_to_verification,
        "attest": provider.respond_to_attestation,
    }[action]
    return {"id": method(packet, result)}


def operate(ws, op, data):
    p = ws.p
    if op == "inspect":
        with p.store.transaction():
            rows = {r["id"]: r for r in mail(p.store)}
        item = rows[data["id"]]
        packet = item["packet"]
        incoming = item["direction"] == "in"
        c = packet["context"]
        reply = None
        req = packet
        if "correlationId" in c:
            req = rows[c["correlationId"]]["packet"]
            p.directory.authenticate(packet, incoming, req)
            assert_result(p.directory, req, packet)
            reply = packet
        else:
            p.directory.authenticate(packet, incoming)
        docs = (
            validate_chain(p.directory, req, reply=reply)
            if c["profile"] == "assurance-v1"
            else []
        )
        if item["receipt"]:
            verify_receipt(p.directory, packet, item["receipt"], 200 if reply else 202)
        return {
            "digest": sdk.digest(packet),
            "records": len(docs),
            "receipt": bool(item["receipt"]),
        }
    if op == "create":
        return create(p, data)
    if op == "dispatch":
        return dispatch(p, data)
    if op in ("approve", "decline", "ask"):
        return decide(ws, op, data)
    if op == "invite":
        with p.store.transaction():
            a = p.store.get("project", data["id"])
            require(a)
        invite(p, a)
    elif op in ("sign", "withdraw"):
        participate(p, data["id"], op == "withdraw")
    elif op in ("grant", "revoke"):
        consent(p, data["id"], "grant" if op == "grant" else "withdraw")
    elif op == "consume":
        p.exchange.consume(data["id"])
    else:
        raise sdk.ProtocolError("NOT_SUPPORTED", "Unknown operation")
    return {}
