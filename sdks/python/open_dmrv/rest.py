"""Framework-neutral network ingress. peer is the authenticated transport identity."""

import json
import re
import ssl
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
from importlib.resources import files
from urllib.parse import unquote, urlsplit

from . import ACTIONS, MEDIA_TYPE, ProtocolError, canonicalize
from .evidence import Vault, verify_bytes, verify_grant
from .network import check, require
from .reservations import reserve, verify_reservation

ERRORS = json.loads(files(__package__).joinpath("errors.json").read_bytes())
LIMIT = 1048576
DISCOVERY = "/.well-known/open-dmrv"
AUX = (
    "/scope/reservations",
    "/evidence/access-grants",
    "/evidence/read",
    "/evidence/consents",
)


def decode(data):
    require(isinstance(data, bytes) and len(data) <= LIMIT, "PAYLOAD_TOO_LARGE")

    def walk(value, depth):
        require(depth <= 48, "SCHEMA_INVALID")
        if isinstance(value, (list, dict)):
            for item in value if isinstance(value, list) else value.values():
                walk(item, depth + 1)

    try:
        value = json.loads(data.decode("utf-8"))
        walk(value, 0)
        require(canonicalize(value) == data, "SCHEMA_INVALID")
        return value
    except (ValueError, RecursionError, OverflowError, UnicodeError) as exc:
        raise ProtocolError("SCHEMA_INVALID", "Invalid network JSON") from exc


def _json(status, value):
    return status, "application/json", canonicalize(value)


def handle(
    exchange,
    method,
    path,
    peer=None,
    body=b"",
    content_type=None,
    idempotency_key=None,
    *,
    read=None,
    resolve=None,
):
    s = exchange.store
    try:
        s.directory.live()
        if method == "GET":
            with s.transaction():
                pass
        if method == "GET" and path == DISCOVERY:
            caps = s.directory.network.capabilities(exchange.signer)
            s.directory.discover(s.id, caps)
            return _json(200, caps)
        require(isinstance(peer, str) and peer, "TOKEN_INVALID")
        s.directory.network.peer(peer)
        if (
            method == "GET"
            and resolve
            and re.fullmatch(
                r"/(registrations|evidence-manifests|claims|reports|verification-results|attestations|status)/[^/?#]+",
                path,
            )
        ):
            _, collection, key = path.split("/")
            doc = resolve(collection, unquote(key, errors="strict"), peer)
            require(doc, "OBJECT_NOT_FOUND")
            return _json(200, doc)
        require(method == "POST", "NOT_SUPPORTED")
        action = path.removeprefix("/")
        if path == "/" + action and action in ACTIONS:
            require(content_type == MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE")
            packet = decode(body)
            c = packet.get("context") if isinstance(packet, dict) else None
            require(
                isinstance(c, dict)
                and c.get("action") == action
                and c.get("messageId") == idempotency_key,
                "INVALID_CONTEXT",
            )
            return _json(
                200 if action.startswith("on_") else 202, exchange.receive(packet, peer)
            )
        require(path in AUX, "NOT_SUPPORTED")
        require(content_type == "application/json", "UNSUPPORTED_MEDIA_TYPE")
        doc = decode(body)
        vault = Vault(s, exchange.signer)
        if path == "/scope/reservations":
            return _json(200, reserve(s, doc, peer, exchange.signer))
        if path == "/evidence/consents":
            return _json(200, vault.consent(doc, peer))
        if path == "/evidence/access-grants":
            return _json(201, vault.grant(doc, peer))
        require(callable(read), "EVIDENCE_UNAVAILABLE")
        data = read(vault.redeem(doc, peer))
        require(len(data) <= LIMIT, "PAYLOAD_TOO_LARGE")
        return 200, "application/octet-stream", verify_bytes(doc, data)
    except Exception as exc:  # noqa: BLE001 - redact errors at the HTTP boundary, including adapter exceptions.
        code = (
            exc.code
            if isinstance(exc, ProtocolError) and exc.code in ERRORS
            else "INTERNAL_ERROR"
        )
        if path in AUX and isinstance(peer, str):
            try:
                with s.transaction():
                    s.log("denied", [peer, path, code])
            except Exception:  # noqa: BLE001 - never expose audit storage details to the peer.
                code = "INTERNAL_ERROR"
        return _json(
            ERRORS[code],
            {"ack": {"status": "NACK"}, "error": {"code": code, "message": code}},
        )


def https_call(
    directory, party, path, doc=None, *, ca=None, cert=None, key=None, token=None
):
    directory.live()
    peer = directory.network.peer(party)
    action = path.removeprefix("/")
    core = action in ACTIONS and path == "/" + action
    require(core or path == DISCOVERY or path in AUX, "NOT_SUPPORTED")
    require(path == DISCOVERY or token or (cert and key), "TOKEN_INVALID")
    if path in AUX:
        check(
            {
                "/scope/reservations": "ReservationRequest",
                "/evidence/consents": "Consent",
                "/evidence/access-grants": "EvidenceRequest",
                "/evidence/read": "EvidenceGrant",
            }[path],
            doc,
        )
        require(
            doc.get("coordinator", doc.get("custodian")) == party
            and doc.get("issuer", doc.get("requester")) == directory.network.local_id,
            "INVALID_CONTEXT",
        )
    data = None if path == DISCOVERY else canonicalize(doc)
    require(data is None or len(data) <= LIMIT, "PAYLOAD_TOO_LARGE")
    headers = {}
    if data is not None:
        headers["Content-Type"] = MEDIA_TYPE if core else "application/json"
    if core:
        require(
            directory.authenticate(doc, False) == peer["baseUrl"] + path,
            "INVALID_CONTEXT",
        )
        headers["Idempotency-Key"] = doc["context"]["messageId"]
    if token:
        headers["Authorization"] = "Bearer " + token
    ctx = ssl.create_default_context(cafile=ca)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    if cert:
        ctx.load_cert_chain(cert, key)
    url = urlsplit(peer["baseUrl"])
    client = HTTPSConnection(url.hostname, url.port, context=ctx, timeout=15)
    try:
        client.connect()
        if "tlsFingerprint" in peer:
            require(
                "sha256:" + sha256(client.sock.getpeercert(True)).hexdigest()
                == peer["tlsFingerprint"],
                "INVALID_SIGNATURE",
            )
        client.request("POST" if data else "GET", path, body=data, headers=headers)
        response = client.getresponse()
        status = response.status
        require(not 300 <= status < 400, "INVALID_CONTEXT")
        bound = 65536 if core else LIMIT
        raw = response.read(bound + 1)
        require(len(raw) <= bound, "PAYLOAD_TOO_LARGE")
        binary = status == 200 and path == "/evidence/read"
        require(
            response.getheader("Content-Type")
            == ("application/octet-stream" if binary else "application/json"),
            "UNSUPPORTED_MEDIA_TYPE",
        )
        result = verify_bytes(doc, raw) if binary else decode(raw)
        if status >= 400:
            check("Nack", result)
        if status < 300 and path in AUX:
            require(
                status == (201 if path == "/evidence/access-grants" else 200),
                "INVALID_CONTEXT",
            )
            if path == "/scope/reservations":
                verify_reservation(directory, doc, result)
            if path == "/evidence/access-grants":
                verify_grant(directory, result, doc)
            if path == "/evidence/consents":
                require(doc == result, "DIGEST_MISMATCH")
        if status == 200 and path == DISCOVERY:
            directory.discover(party, result)
        return status, result
    finally:
        client.close()


def deliver(exchange, credentials):
    job = exchange.claim()
    if not job:
        return None
    c = job["packet"]["context"]
    peer = c["receiver"]["partyId"]
    try:
        status, body = https_call(
            exchange.store.directory,
            peer,
            "/" + c["action"],
            job["packet"],
            **credentials(peer),
        )
        return exchange.settle(job, status, body)
    except ProtocolError as exc:
        if exc.code in (
            "INVALID_SIGNATURE",
            "SCHEMA_INVALID",
            "INVALID_CONTEXT",
            "UNSUPPORTED_MEDIA_TYPE",
            "PAYLOAD_TOO_LARGE",
            "TOKEN_INVALID",
        ):
            exchange.settle(job, 400)
        raise
    except (OSError, HTTPException):
        return exchange.settle(job, 0)
