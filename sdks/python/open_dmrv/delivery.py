import json
from secrets import randbelow
from uuid import uuid4

from . import (
    ProtocolError,
    acknowledge,
    canonicalize,
    digest,
    envelope,
    validate,
    verify,
)
from .assurance import validate_chain
from .network import check, now, require, timestamp
from .reservations import assert_result

DAY = 86400000


def _packet(row):
    p = json.loads(row["packet"])
    require(digest(p) == row["fingerprint"], "DIGEST_MISMATCH")
    return p


def verify_receipt(directory, packet, receipt, status):
    validate("Ack", receipt)
    c = packet["context"]
    peer = c["receiver"]
    created = timestamp(receipt["proof"]["created"])
    trust = directory.trust(
        peer["partyId"], receipt["proof"]["verificationMethod"], peer["role"], created
    )
    require(
        status == (200 if "correlationId" in c else 202)
        and receipt["messageId"] == c["messageId"]
        and receipt["receiver"] == peer["partyId"]
        and receipt["digest"] == digest(packet)
        and abs(timestamp(receipt["receivedAt"]) - created) <= 60000
        and verify(receipt, **trust),
        "INVALID_SIGNATURE",
    )
    return receipt


class Exchange:
    def __init__(self, store, signer, *, resolve=None, status=None):
        self.resolve, self.status_for = resolve, status
        self.store, self.signer = store, signer

    def _row(self, key):
        return self.store.db.execute(
            "SELECT * FROM dmrv_mail WHERE id=?", (key,)
        ).fetchone()

    def _save(self, packet, incoming, peer=None, replacement=None, received_uri=None):
        s = self.store
        d = s.directory
        c = check("Envelope", packet)["context"]
        key, fp, direction = c["messageId"], digest(packet), "in" if incoming else "out"
        if incoming:
            require(c["sender"]["partyId"] == peer)
        with s.transaction():
            # Check the actual listener before replaying even an existing receipt.
            original = None
            if "correlationId" in c:
                request = self._row(c["correlationId"])
                require(
                    request
                    and request["direction"] != direction
                    and not request["correlation"],
                    "UNEXPECTED_CALLBACK",
                )
                original = _packet(request)
            uri = d.authenticate(packet, incoming, original)
            if incoming and original:
                local = d.network.peer(s.id)
                if received_uri is None:
                    require(
                        c["action"] not in local.get("callbackEndpoints", {}),
                        "CALLBACK_URI_INVALID",
                    )
                    received_uri = local["baseUrl"] + "/" + c["action"]
                require(received_uri == uri, "CALLBACK_URI_INVALID")
            old = self._row(key)
            if old:
                require(
                    old["direction"] == direction and old["fingerprint"] == fp,
                    "CONFLICTING_MESSAGE",
                )
                return json.loads(old["receipt"]) if incoming else key
            at = now()
            require(
                -60000
                <= at - timestamp(c["timestamp"])
                <= (DAY if incoming else 300000),
                "INVALID_CONTEXT",
            )
            if replacement:
                require(not s.get("replacement", replacement), "CONFLICTING_REVISION")
                s.put("replacement", replacement, key)
                s.log("replacement", [replacement, key])
            corr = c.get("correlationId")
            if not corr and c["profile"] == "assurance-v1":
                validate_chain(d, packet, resolve=self.resolve)
            if corr:
                require(
                    not s.db.execute(
                        "SELECT 1 FROM dmrv_mail WHERE correlation=?", (corr,)
                    ).fetchone(),
                    "UNEXPECTED_CALLBACK",
                )
                assert_result(d, original, packet)
                if (
                    c["profile"] == "assurance-v1"
                    and packet["message"]["status"] == "completed"
                ):
                    validate_chain(
                        d,
                        original,
                        resolve=self.resolve,
                        status=self.status_for,
                        require_active=not incoming,
                        reply=packet,
                    )
                    if not incoming:
                        m = packet["message"]
                        record = (
                            m["registrationResults"][0]
                            if "registrationResults" in m
                            else next(
                                m[k]
                                for k in (
                                    "evidenceManifest",
                                    "claim",
                                    "verificationResult",
                                    "attestation",
                                )
                                if k in m
                            )
                        )
                        require(
                            not s.get("issued", record["id"]), "CONFLICTING_REVISION"
                        )
                        s.put("issued", record["id"], record)
                s.db.execute(
                    "UPDATE dmrv_mail SET state='complete',lease=NULL,error=NULL WHERE id=?",
                    (corr,),
                )
            receipt = (
                verify_receipt(
                    d, packet, acknowledge(packet, self.signer), 200 if corr else 202
                )
                if incoming
                else None
            )
            state = "received" if incoming else "queued"
            s.db.execute(
                "INSERT INTO dmrv_mail(id,direction,packet,fingerprint,state,created,due,receipt,correlation) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    key,
                    direction,
                    canonicalize(packet).decode(),
                    fp,
                    state,
                    at,
                    at,
                    canonicalize(receipt).decode() if receipt else None,
                    corr,
                ),
            )
            s.log(state, fp)
            return receipt if incoming else key

    def receive(self, packet, authenticated_party, received_uri=None):
        return self._save(packet, True, authenticated_party, received_uri=received_uri)

    def enqueue(self, packet):
        return self._save(packet, False)

    def replace(self, key, provider):
        with self.store.lock:
            original = self._row(key)
            require(
                original
                and original["direction"] == "out"
                and not original["correlation"]
                and original["state"] == "complete",
                "INVALID_CONTEXT",
            )
            packet = _packet(original)
            c = packet["context"]
            response = self.store.db.execute(
                "SELECT * FROM dmrv_mail WHERE correlation=?", (key,)
            ).fetchone()
            require(
                response
                and response["direction"] == "in"
                and _packet(response)["message"]["status"] == "failed"
                and provider != c["receiver"]["partyId"],
                "INVALID_CONTEXT",
            )
            ctx = self.store.directory.network.context(
                provider,
                c["action"],
                c["activityId"],
                c["transactionId"],
                c["subjects"],
                c["callbackUri"],
            )
            ctx["profile"] = c["profile"]
            return self._save(
                envelope(ctx, packet["message"], self.signer), False, replacement=key
            )

    def inbox(self):
        with self.store.transaction():
            return [
                _packet(row)
                for row in self.store.db.execute(
                    "SELECT * FROM dmrv_mail WHERE state='received' ORDER BY created,id LIMIT 100"
                )
            ]

    def reply(self, key):
        with self.store.transaction():
            original = self._row(key)
            require(
                original
                and original["direction"] == "out"
                and not original["correlation"],
                "OBJECT_NOT_FOUND",
            )
            row = self.store.db.execute(
                "SELECT * FROM dmrv_mail WHERE correlation=? AND direction='in'", (key,)
            ).fetchone()
            return _packet(row) if row else None

    def consume(self, key):
        with self.store.transaction():
            row = self._row(key)
            require(
                row
                and row["direction"] == "in"
                and row["correlation"]
                and row["state"] == "received",
                "UNEXPECTED_CALLBACK",
            )
            self.store.db.execute(
                "UPDATE dmrv_mail SET state='complete' WHERE id=?", (key,)
            )
            self.store.log("consumed", key)

    def status(self, key):
        with self.store.transaction():
            row = self._row(key)
            require(row, "OBJECT_NOT_FOUND")
            return {
                **{k: row[k] for k in ("state", "attempts", "due", "error")},
                "receipt": json.loads(row["receipt"]) if row["receipt"] else None,
            }

    def problems(self):
        with self.store.transaction():
            return [
                dict(row)
                for row in self.store.db.execute(
                    "SELECT id,state,error FROM dmrv_mail WHERE state='dead' OR (state='waiting' AND due<=?) ORDER BY due LIMIT 100",
                    (now(),),
                )
            ]

    def retry(self, key):
        with self.store.transaction():
            row, at = self._row(key), now()
            require(
                row
                and row["state"] == "dead"
                and at - timestamp(_packet(row)["context"]["timestamp"]) < DAY,
                "INVALID_CONTEXT",
            )
            self.store.db.execute(
                "UPDATE dmrv_mail SET state='queued',attempts=0,due=?,error=NULL WHERE id=?",
                (at, key),
            )
            self.store.log("retry", key)

    def claim(self):
        s = self.store
        with s.transaction():
            at = now()
            row = s.db.execute(
                "SELECT * FROM dmrv_mail WHERE state IN ('queued','sending') AND due<=? ORDER BY due,created,id LIMIT 1",
                (at,),
            ).fetchone()
            if not row:
                return None
            packet, lease, key = _packet(row), str(uuid4()), row["id"]
            if (
                row["attempts"] >= 12
                or at - timestamp(packet["context"]["timestamp"]) > DAY
            ):
                s.db.execute(
                    "UPDATE dmrv_mail SET state='dead',lease=NULL,error='PROCESSING_TIMEOUT' WHERE id=?",
                    (key,),
                )
                s.log("dead", key)
                return None
            try:
                original = None
                if row["correlation"]:
                    request = self._row(row["correlation"])
                    require(
                        request and request["direction"] == "in", "UNEXPECTED_CALLBACK"
                    )
                    original = _packet(request)
                endpoint = s.directory.authenticate(packet, False, original)
            except ProtocolError as exc:
                s.db.execute(
                    "UPDATE dmrv_mail SET state='dead',lease=NULL,error=? WHERE id=?",
                    (exc.code, key),
                )
                s.log("dead", [key, exc.code])
                return None
            s.db.execute(
                "UPDATE dmrv_mail SET state='sending',lease=?,due=?,attempts=attempts+1 WHERE id=?",
                (lease, at + 60000, key),
            )
            return {
                "id": key,
                "lease": lease,
                "packet": packet,
                "endpoint": endpoint,
                **({"original": original} if original else {}),
            }

    def settle(self, job, status, body=None):
        s = self.store
        with s.transaction():
            key = job["id"]
            row = self._row(key)
            require(row and row["direction"] == "out", "INVALID_CONTEXT")
            late = row["state"] == "complete" and not row["receipt"]
            if not late:
                require(
                    row["state"] == "sending" and row["lease"] == job["lease"],
                    "CONFLICTING_REVISION",
                )
            at = due = now()
            receipt = error = None
            if status in (200, 202):
                verify_receipt(s.directory, _packet(row), body, status)
                receipt = canonicalize(body).decode()
                state = "complete" if row["correlation"] or late else "waiting"
                if state == "waiting":
                    due = at + DAY
            else:
                if late:
                    return "complete"
                retry = (
                    status in (0, 408, 429, 500, 502, 503, 504) and row["attempts"] < 12
                )
                error = "PROCESSING_TIMEOUT" if status == 0 else f"HTTP_{status}"
                state = "queued" if retry else "dead"
                hint = (
                    body.get("error", {}).get("retryAfterSeconds")
                    if isinstance(body, dict) and isinstance(body.get("error"), dict)
                    else None
                )
                due = at + max(
                    min(hint, 86400) * 1000 if type(hint) is int else 0,
                    (500 + randbelow(501)) * min(2 ** (row["attempts"] - 1), 900),
                )
            s.db.execute(
                "UPDATE dmrv_mail SET state=?,due=?,receipt=?,error=?,lease=NULL WHERE id=?",
                (state, due, receipt, error, key),
            )
            s.log(state, [key, row["attempts"], error])
            return state
