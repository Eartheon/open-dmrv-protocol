from hashlib import sha256
from uuid import uuid4

from . import digest, sign, verify
from .network import check, now, require, timestamp

ASSET = ("assetId", "periodId", "subject", "expectedDigest")
SCOPE = ASSET + ("custodian", "requester", "role", "purpose")


def _key(doc):
    return digest([doc[k] for k in SCOPE])


def verify_grant(directory, grant, request):
    check("EvidenceGrant", grant)
    check("EvidenceRequest", request)
    require(
        _key(grant) == _key(request) and grant["requestDigest"] == digest(request),
        "ACCESS_SCOPE_INSUFFICIENT",
    )
    created = timestamp(grant["proof"]["created"])
    require(now() < grant["expiresAt"] <= created + 120000, "ACCESS_GRANT_EXPIRED")
    trust = directory.trust(
        request["custodian"], grant["proof"]["verificationMethod"], "custodian", created
    )
    require(verify(grant, **trust, purpose="capabilityDelegation"), "INVALID_SIGNATURE")
    return grant


def verify_bytes(grant, data):
    require(
        "sha256:" + sha256(data).hexdigest() == grant["expectedDigest"],
        "DIGEST_MISMATCH",
    )
    return data


class Vault:
    def __init__(self, store, signer):
        self.store = store
        self.signer = signer

    def register(self, policy):
        check("AssetPolicy", policy)
        s = self.store
        with s.transaction():
            require(
                "controller" in s.directory.network.peer(policy["controller"])["roles"]
                and "custodian" in s.directory.network.peer(s.id)["roles"]
            )
            require(
                not s.get("asset", policy["assetId"])
                and not s.get("retired", digest(policy["assetId"]))
                and policy["deleteAfter"] > now(),
                "CONFLICTING_REVISION",
            )
            s.put("asset", policy["assetId"], policy)
            s.log("asset", policy)

    def purge(self, remove):
        s = self.store
        with s.transaction():
            expired = s.db.execute(
                "SELECT id FROM dmrv_state WHERE category='asset' AND json_extract(body,'$.deleteAfter')<=? ORDER BY id LIMIT 100",
                (now(),),
            ).fetchall()
        count = 0
        for (key,) in expired:
            require(remove(key) is True, "EVIDENCE_UNAVAILABLE")
            with s.transaction():
                asset = s.get("asset", key)
                if not asset:
                    continue
                require(asset["deleteAfter"] <= now(), "INVALID_CONTEXT")
                s.db.execute(
                    """DELETE FROM dmrv_state WHERE category='grant-index' AND id IN
                  (SELECT json_extract(body,'$.grant.id') FROM dmrv_state WHERE category='grant' AND json_extract(body,'$.grant.assetId')=?)""",
                    (key,),
                )
                s.db.execute(
                    """DELETE FROM dmrv_state WHERE (category IN ('asset','consent') AND json_extract(body,'$.assetId')=?)
                    OR (category='grant' AND json_extract(body,'$.grant.assetId')=?)""",
                    (key, key),
                )
                s.put("retired", digest(key), True)
                s.log("purged", key)
                count += 1
        return count

    def _policy(self, doc):
        p = self.store.get("asset", doc["assetId"])
        require(
            p
            and all(doc[k] == p[k] for k in ASSET)
            and doc["custodian"] == self.store.id
            and p["deleteAfter"] > now(),
            "ACCESS_SCOPE_INSUFFICIENT",
        )
        return p

    def consent(self, doc, peer):
        check("Consent", doc)
        s = self.store
        with s.transaction():
            p = self._policy(doc)
            require(peer == p["controller"])
            s.directory.record(doc, peer, "controller")
            previous = s.get("consent", _key(doc))
            if previous == doc:
                return previous
            require(
                doc["revision"] == (previous["revision"] if previous else 0) + 1,
                "CONFLICTING_REVISION",
            )
            if doc["decision"] == "grant":
                require(
                    now() < doc["expiresAt"] <= p["deleteAfter"]
                    and doc["role"]
                    in s.directory.network.peer(doc["requester"])["roles"]
                )
            s.put("consent", _key(doc), doc)
            s.log(doc["decision"], doc)
            return doc

    def _authorize(self, req, peer):
        s = self.store
        p = self._policy(req)
        c = s.get("consent", _key(req))
        require(
            peer == req["requester"]
            and c
            and c["decision"] == "grant"
            and c["expiresAt"] > now(),
            "ACCESS_SCOPE_INSUFFICIENT",
        )
        s.directory.record(c, p["controller"], "controller")
        trust = s.directory.trust(
            peer,
            req["proof"]["verificationMethod"],
            req["role"],
            timestamp(req["proof"]["created"]),
        )
        require(
            verify(req, **trust, purpose="authentication", challenge=req["id"]),
            "INVALID_SIGNATURE",
        )
        return c

    def grant(self, request, peer):
        check("EvidenceRequest", request)
        s = self.store
        with s.transaction():
            c = self._authorize(request, peer)
            existing = s.get("grant", request["id"])
            if existing:
                require(
                    not existing["used"]
                    and existing["grant"]["consentDigest"] == digest(c)
                )
                return verify_grant(s.directory, existing["grant"], request)
            require(
                abs(now() - timestamp(request["proof"]["created"])) <= 60000,
                "INVALID_CONTEXT",
            )
            doc = {k: request[k] for k in SCOPE}
            doc.update(
                type="EvidenceGrant",
                id=uuid4().urn,
                requestDigest=digest(request),
                consentDigest=digest(c),
                expiresAt=min(c["expiresAt"], now() + 120000),
            )
            grant = verify_grant(
                s.directory,
                sign(doc, **self.signer, purpose="capabilityDelegation"),
                request,
            )
            s.put(
                "grant",
                request["id"],
                {"grant": grant, "request": request, "used": False},
            )
            s.put("grant-index", grant["id"], request["id"])
            s.log("issued", grant)
            return grant

    def redeem(self, grant, peer):
        check("EvidenceGrant", grant)
        s = self.store
        with s.transaction():
            key = s.get("grant-index", grant["id"])
            row = key and s.get("grant", key)
            require(row and not row["used"] and row["grant"] == grant)
            c = self._authorize(row["request"], peer)
            require(digest(c) == grant["consentDigest"])
            verify_grant(s.directory, grant, row["request"])
            s.put("grant", key, {**row, "used": True})
            s.log("redeemed", grant)
            return grant["assetId"]
