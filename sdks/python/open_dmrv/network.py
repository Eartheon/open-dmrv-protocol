"""Participant routes for the v0.3 network binding."""

import json
import re
from copy import deepcopy
from datetime import datetime
from importlib.resources import files
from time import time_ns
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    PublicFormat,
    load_pem_public_key,
)
from jsonschema import Draft202012Validator, FormatChecker

from . import (
    ACTIONS,
    MEDIA_TYPE,
    VERSION,
    ProtocolError,
    _now,
    assert_reply,
    digest,
    sign,
    validate,
    verify,
    verify_envelope,
)

RELEASE = "0.3.0"
_schema = json.loads(files(__package__).joinpath("network.json").read_bytes())
_validator = Draft202012Validator(_schema, format_checker=FormatChecker())


def require(value, code="ACCESS_DENIED"):
    if not value:
        raise ProtocolError(code, code)


def check(name, value):
    require(
        name in _schema["$defs"]
        and _validator.evolve(schema={"$ref": f"#/$defs/{name}"}).is_valid(value),
        "SCHEMA_INVALID",
    )
    return value


def _valid_origin(origin):
    try:
        url = urlsplit(origin)
        host = url.hostname
        canonical = (
            "https://" + host + (f":{url.port}" if url.port not in (None, 443) else "")
        )
        labels = host.split(".")
        if re.fullmatch(r"[0-9]+|0x[0-9a-f]+", labels[-1]):
            from ipaddress import IPv4Address

            if str(IPv4Address(host)) != host:
                return False
        return (
            canonical == origin
            and url.port != 0
            and len(host) <= 253
            and all(
                re.fullmatch(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?", s) for s in labels
            )
        )
    except (ValueError, TypeError):
        return False


def receiving_role(action):
    return "implement" if action.startswith("on_") else action


class Network:
    def __init__(self, config, local_id):
        check("NetworkConfig", config)
        self._parties = {}
        self._certs = {}
        origins, agents = set(), set()
        for p in deepcopy(config["participants"]):
            require(
                _valid_origin(p["baseUrl"])
                and p["baseUrl"] not in origins
                and p["agentId"] not in agents
                and p["partyId"] not in self._parties,
                "INVALID_CONTEXT",
            )
            require(
                all(receiving_role(a) in p["roles"] for a in p["actions"]),
                "UNAUTHORISED_ROLE",
            )
            origins.add(p["baseUrl"])
            agents.add(p["agentId"])
            self._parties[p["partyId"]] = p
            require(
                ("assurance-v1" in p["profiles"]) == bool(p.get("bundleModes")),
                "PROFILE_NOT_SUPPORTED",
            )
            if "tlsFingerprint" in p:
                require(p["tlsFingerprint"] not in self._certs, "INVALID_CONTEXT")
                self._certs[p["tlsFingerprint"]] = p["partyId"]
        owners = {p["baseUrl"]: p["partyId"] for p in self._parties.values()}
        pins = self._certs.copy()
        for p in self._parties.values():
            extra = set()
            for action, urls in p.get("callbackEndpoints", {}).items():
                require(action in p["actions"], "UNAUTHORISED_ROLE")
                for url in urls:
                    origin, path = url[: url.index("/", 8)], url[url.index("/", 8) :]
                    require(
                        _valid_origin(origin)
                        and not {".", ".."}.intersection(path.split("/"))
                        and (path[1:] not in ACTIONS or path == "/" + action)
                        and path.split("/")[1]
                        not in ("scope", "participation", "evidence", ".well-known")
                        and owners.setdefault(origin, p["partyId"]) == p["partyId"],
                        "CALLBACK_URI_INVALID",
                    )
                    if origin != p["baseUrl"]:
                        extra.add(origin)
            for origin, pin in p.get("callbackTlsFingerprints", {}).items():
                require(
                    origin in extra
                    and pins.setdefault(pin, p["partyId"]) == p["partyId"],
                    "CALLBACK_URI_INVALID",
                )
        self.domain = config["domain"]
        self._authorities = {}
        for rule in config["authorities"]:
            name, party = rule["namespace"], rule["coordinator"]
            require(
                name not in self._authorities
                and "coordinator" in self.peer(party)["roles"],
                "INVALID_CONTEXT",
            )
            self._authorities[name] = party
        self.proof_domain = config["proofDomain"]
        self.local_id = self.peer(local_id)["partyId"]

    def peer(self, party):
        require(party in self._parties, "UNAUTHORISED_ROLE")
        return deepcopy(self._parties[party])

    def certificate_party(self, fingerprint):
        require(fingerprint in self._certs, "TOKEN_INVALID")
        return self._certs[fingerprint]

    def coordinator(self, namespace):
        require(namespace in self._authorities, "INVALID_CONTEXT")
        return self._authorities[namespace]

    @property
    def requires_reservation(self):
        return bool(self._authorities)

    def endpoint(self, party, action, callback_uri=None):
        p = self.peer(party)
        require(action in p["actions"], "UNAUTHORISED_ROLE")
        allowed = p.get("callbackEndpoints", {}).get(
            action, [p["baseUrl"] + "/" + action]
        )
        if callback_uri is None:
            return allowed[0]
        require(
            action.startswith("on_") and callback_uri in allowed, "CALLBACK_URI_INVALID"
        )
        return callback_uri

    def context(
        self, party, action, activity_id, transaction_id, subjects, callback_uri=None
    ):
        require(not action.startswith("on_"), "INVALID_CONTEXT")

        def identity(p, role):
            return {"partyId": p["partyId"], "agentId": p["agentId"], "role": role}

        self.endpoint(party, action)
        return {
            "domain": self.domain,
            "action": action,
            "profile": "core",
            "activityId": activity_id,
            "transactionId": transaction_id,
            "subjects": subjects,
            "sender": identity(self.peer(self.local_id), "implement"),
            "receiver": identity(self.peer(party), action),
            "callbackUri": self.endpoint(self.local_id, "on_" + action, callback_uri),
        }

    def route(self, packet, incoming=True, original=None):
        c = check("Envelope", packet)["context"]
        a, b = self.peer(c["sender"]["partyId"]), self.peer(c["receiver"]["partyId"])
        action = c["action"]
        callback = action.startswith("on_")
        verb = action.removeprefix("on_")
        for p in (a, b):
            require(c["profile"] in p["profiles"], "PROFILE_NOT_SUPPORTED")
            if not callback and c["profile"] == "assurance-v1":
                require(
                    packet["message"]["assurance"]["mode"] in p["bundleModes"],
                    "PROFILE_NOT_SUPPORTED",
                )
        require(
            c["domain"] == self.domain
            and self.local_id == (b if incoming else a)["partyId"]
            and c["sender"]["agentId"] == a["agentId"]
            and c["receiver"]["agentId"] == b["agentId"],
            "INVALID_CONTEXT",
        )
        require(
            c["sender"]["role"] == (verb if callback else "implement")
            and c["receiver"]["role"] == receiving_role(action),
            "UNAUTHORISED_ROLE",
        )
        if callback:
            self.endpoint(a["partyId"], verb)
        else:
            self.endpoint(a["partyId"], "on_" + verb, c["callbackUri"])
        if action == "monitor":
            period = packet["message"]["observationRequest"]["temporal"]
            require(period["start"] <= period["end"], "INVALID_CONTEXT")
        if verb == "verify":
            require(
                a["organizationId"] != b["organizationId"],
                "INDEPENDENCE_REQUIREMENT_FAILED",
            )
        if original is not None:
            require(callback, "INVALID_CONTEXT")
            assert_reply(original, packet)
            return self.endpoint(
                b["partyId"], action, original["context"]["callbackUri"]
            )
        # A callback has no URI of its own. Never guess among configured routes.
        require(action not in b.get("callbackEndpoints", {}), "CALLBACK_URI_INVALID")
        return self.endpoint(b["partyId"], action)

    def capabilities(self, signer):
        p = self.peer(self.local_id)
        data = {
            k: p[k] for k in ("partyId", "agentId", "actions", "profiles", "baseUrl")
        }
        data.update(
            protocol="org.open-dmrv",
            version=VERSION,
            mediaType=MEDIA_TYPE,
            retentionDays=30,
            issuedAt=_now(),
            verificationMethods=[signer["verification_method"]],
        )
        return validate("Capabilities", sign(data, **signer))


SKEW = 60000


def now():
    return time_ns() // 1000000


def timestamp(value):
    require(isinstance(value, str) and value.endswith("Z"), "INVALID_CONTEXT")
    try:
        return round(datetime.fromisoformat(value).timestamp() * 1000)
    except ValueError as exc:
        raise ProtocolError("INVALID_CONTEXT", "Invalid time") from exc


def _public(value):
    key = load_pem_public_key(value.encode())
    require(
        isinstance(key, ec.EllipticCurvePublicKey)
        and isinstance(key.curve, ec.SECP256R1),
        "INVALID_SIGNATURE",
    )
    return key.public_bytes(Encoding.PEM, PublicFormat.SubjectPublicKeyInfo).decode()


class Directory:
    def __init__(self, document, anchor, local_id, minimum_serial):
        check("TrustDirectory", document)
        config = document["config"]
        self.serial = document["serial"]
        self.fingerprint = digest(document)
        self.expires_at = document["expiresAt"]
        issued = document["issuedAt"]
        require(
            document["issuer"] == anchor["issuer"]
            and config["proofDomain"] == anchor["domain"]
            and config["domain"] == anchor["business_domain"]
            and verify(
                document,
                **{
                    k: anchor[k]
                    for k in ("domain", "verification_method", "public_key")
                },
            ),
            "INVALID_SIGNATURE",
        )
        require(
            type(minimum_serial) is int and 1 <= minimum_serial <= self.serial,
            "CONFLICTING_REVISION",
        )
        require(
            issued <= now() + SKEW
            and 0 < self.expires_at - issued <= 86400000
            and abs(timestamp(document["proof"]["created"]) - issued) <= SKEW,
            "INVALID_CONTEXT",
        )
        self.network = Network(config, local_id)
        self._keys = {}
        public = {_public(anchor["public_key"])}
        for entry in deepcopy(document["keys"]):
            member = self.network.peer(entry["partyId"])
            require(
                set(entry["roles"]) <= set(member["roles"])
                and entry["validFrom"] < entry["validUntil"],
                "UNAUTHORISED_ROLE",
            )
            require(
                entry["publicKey"].startswith("-----BEGIN PUBLIC KEY-----"),
                "INVALID_SIGNATURE",
            )
            pem = _public(entry["publicKey"])
            method = entry["verificationMethod"]
            require(
                pem not in public
                and method not in self._keys
                and method != anchor["verification_method"],
                "INVALID_SIGNATURE",
            )
            self._keys[method] = {**entry, "publicKey": pem}
            public.add(pem)
        self.live()

    def live(self):
        require(now() < self.expires_at, "EXPIRED_KEY")

    def trust(self, party, method, role, created, observed_at=None):
        self.live()
        k = self._keys.get(method)
        require(
            k and k["partyId"] == party and (not role or role in k["roles"]),
            "UNAUTHORISED_ROLE",
        )
        seen = now() if observed_at is None else observed_at
        require(
            type(seen) is int
            and seen <= now()
            and type(created) is int
            and created <= seen + SKEW,
            "INVALID_CONTEXT",
        )
        require(
            k["validFrom"] <= min(created, seen)
            and max(created, seen) < k["validUntil"],
            "EXPIRED_KEY",
        )
        require(
            "revokedAt" not in k or max(created, seen) < k["revokedAt"], "REVOKED_KEY"
        )
        return {
            "public_key": k["publicKey"],
            "verification_method": method,
            "domain": self.network.proof_domain,
        }

    def record(self, doc, party, role, observed_at=None):
        require(doc.get("issuer") == party, "UNAUTHORISED_ROLE")
        p = doc["proof"]
        require(
            verify(
                doc,
                **self.trust(
                    party,
                    p["verificationMethod"],
                    role,
                    timestamp(p["created"]),
                    observed_at,
                ),
            ),
            "INVALID_SIGNATURE",
        )
        return doc

    def authenticate(self, packet, incoming=True, original=None):
        endpoint = self.network.route(packet, incoming, original)
        c, p = packet["context"], packet["proof"]
        created = timestamp(p["created"])
        require(abs(timestamp(c["timestamp"]) - created) <= SKEW, "INVALID_CONTEXT")
        verify_envelope(
            packet,
            self.trust(
                c["sender"]["partyId"],
                p["verificationMethod"],
                c["sender"]["role"],
                created,
            ),
        )
        if original is not None:
            self.authenticate(original, not incoming)
        return endpoint

    def discover(self, party, document):
        p = self.network.peer(party)
        d = validate("Capabilities", document)
        ts, created = timestamp(d["issuedAt"]), timestamp(d["proof"]["created"])
        method = d["proof"]["verificationMethod"]
        require(
            abs(ts - created) <= SKEW
            and abs(now() - ts) <= 300000
            and all(
                d[k] == p[k]
                for k in ("partyId", "agentId", "baseUrl", "actions", "profiles")
            )
            and method in d["verificationMethods"],
            "INVALID_CONTEXT",
        )
        require(
            verify(d, **self.trust(party, method, None, created)), "INVALID_SIGNATURE"
        )
        for key in d["verificationMethods"]:
            self.trust(party, key, None, created)
        return p

    def independent(self, verifier, other_parties):
        v = self.network.peer(verifier)
        require(
            "verify" in v["roles"]
            and other_parties
            and all(
                self.network.peer(p)["organizationId"] != v["organizationId"]
                for p in other_parties
            ),
            "INDEPENDENCE_REQUIREMENT_FAILED",
        )
