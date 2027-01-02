"""Open dMRV HTTP binding. Trust keys are supplied by the caller, never by a packet."""

import json
from datetime import UTC, datetime
from hashlib import sha256
from importlib.resources import files
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

import base58
import rfc8785
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from jsonschema import Draft202012Validator, FormatChecker

VERSION = "0.1.0"
MEDIA_TYPE = f"application/vnd.open-dmrv+json;version={VERSION}"
_schema = json.loads(files(__package__).joinpath("schema.json").read_bytes())
_defs = _schema["$defs"]
ACTIONS = tuple(item["$ref"].split("/")[-1] for item in _defs["Envelope"]["oneOf"])
_validator = Draft202012Validator(_schema, format_checker=FormatChecker())


class ProtocolError(ValueError):
    def __init__(self, code: str, message: str, pointer: str = ""):
        super().__init__(message)
        self.code = code
        self.pointer = pointer


def _now():
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def canonicalize(value):
    """Return canonical UTF-8 bytes, ready to persist for retries."""
    return rfc8785.dumps(value)


def digest(value):
    return "sha256:" + sha256(canonicalize(value)).hexdigest()


def validate(name, value):
    if name not in _defs:
        raise ValueError("Unknown schema: " + name)
    validator = _validator.evolve(schema={"$ref": f"#/$defs/{name}"})
    error = next(validator.iter_errors(value), None)
    if error:
        pointer = "".join(
            "/" + str(k).replace("~", "~0").replace("/", "~1")
            for k in error.absolute_path
        )
        raise ProtocolError(
            "SCHEMA_INVALID", f"{name} {pointer}: failed {error.validator}", pointer
        )
    return value


def validate_envelope(packet, action=None):
    context = packet.get("context") if isinstance(packet, dict) else None
    if (
        not isinstance(context, dict)
        or context.get("action") not in ACTIONS
        or (action is not None and action != context["action"])
    ):
        raise ProtocolError("INVALID_CONTEXT", "Wrong action")
    profile = context.get("profile")
    registration = profile == "oncm-registration" and context["action"] in (
        "register",
        "on_register",
    )
    if profile not in ("core", "oncm-pilot", "assurance-v1") and not registration:
        raise ProtocolError("PROFILE_NOT_SUPPORTED", "Unknown profile")
    prefix = "Registry_" if registration else "Core_" if profile == "core" else "Pilot_"
    if profile == "assurance-v1":
        prefix = "Assurance_"
    validate(prefix + context["action"], packet)
    if (
        packet["proof"]["challenge"] != context["messageId"]
        or context.get("correlationId") == context["messageId"]
    ):
        raise ProtocolError("INVALID_CONTEXT", "Invalid message binding")
    return packet


def keypair():
    key = ec.generate_private_key(ec.SECP256R1())
    return {
        "private_key": key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode(),
        "public_key": key.public_key()
        .public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        .decode(),
    }


def _input(doc, options):
    return sha256(canonicalize(options)).digest() + sha256(canonicalize(doc)).digest()


def sign(
    document,
    *,
    private_key,
    verification_method,
    domain,
    purpose="assertionMethod",
    challenge=None,
):
    if not domain or not verification_method:
        raise ValueError("A verification method and domain are required")
    key = serialization.load_pem_private_key(private_key.encode(), password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(
        key.curve, ec.SECP256R1
    ):
        raise TypeError("Expected a P-256 key")
    doc = {k: v for k, v in document.items() if k != "proof"}
    options = {
        "type": "DataIntegrityProof",
        "cryptosuite": "ecdsa-jcs-2019",
        "created": _now(),
        "verificationMethod": verification_method,
        "domain": domain,
        "proofPurpose": purpose,
    }
    if challenge is not None:
        options["challenge"] = challenge
    if "@context" in doc:
        options["@context"] = doc["@context"]
    der = key.sign(_input(doc, options), ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(der)
    options["proofValue"] = (
        "z" + base58.b58encode(r.to_bytes(32, "big") + s.to_bytes(32, "big")).decode()
    )
    return {**doc, "proof": options}


def verify(
    document,
    *,
    public_key,
    verification_method,
    domain,
    purpose="assertionMethod",
    challenge=None,
):
    try:
        doc = dict(document)
        opts = dict(doc.pop("proof"))
        signature = opts.pop("proofValue")
        if (
            not domain
            or not verification_method
            or opts["domain"] != domain
            or opts["verificationMethod"] != verification_method
        ):
            return False
        if (
            opts["type"] != "DataIntegrityProof"
            or opts["cryptosuite"] != "ecdsa-jcs-2019"
            or opts["proofPurpose"] != purpose
            or opts.get("challenge") != challenge
        ):
            return False
        if (
            opts.get("@context") != doc.get("@context")
            or not isinstance(signature, str)
            or not signature.startswith("z")
            or not 65 <= len(signature) <= 89
        ):
            return False
        raw = base58.b58decode(signature[1:])
        if len(raw) != 64 or base58.b58encode(raw).decode() != signature[1:]:
            return False
        key = serialization.load_pem_public_key(public_key.encode())
        if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(
            key.curve, ec.SECP256R1
        ):
            return False
        der = utils.encode_dss_signature(
            int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")
        )
        key.verify(der, _input(doc, opts), ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, KeyError, TypeError):
        return False


def verify_envelope(packet, trust, action=None):
    validate_envelope(packet, action)
    if not verify(
        packet,
        **{
            **trust,
            "purpose": "authentication",
            "challenge": packet["context"]["messageId"],
        },
    ):
        raise ProtocolError("INVALID_SIGNATURE", "Envelope proof failed")
    return packet


def assert_reply(request, reply):
    a = validate_envelope(request)["context"]
    b = validate_envelope(reply, "on_" + a["action"])["context"]
    if (
        a["messageId"] != b["correlationId"]
        or a["sender"] != b["receiver"]
        or a["receiver"] != b["sender"]
        or any(
            a[k] != b[k]
            for k in ("transactionId", "activityId", "profile", "domain", "subjects")
        )
    ):
        raise ProtocolError("UNEXPECTED_CALLBACK", "Request and callback do not match")
    return reply


def envelope(context, message, signer):
    c = {
        "protocol": "org.open-dmrv",
        "version": VERSION,
        "profile": "core",
        "messageId": uuid4().urn,
        "timestamp": _now(),
        **context,
    }
    return validate_envelope(
        sign(
            {"context": c, "message": message},
            **{**signer, "purpose": "authentication", "challenge": c["messageId"]},
        )
    )


def callback(request, message, signer):
    a = validate_envelope(request)["context"]
    context = {
        k: v for k, v in a.items() if k not in ("messageId", "timestamp", "callbackUri")
    }
    context.update(
        action="on_" + a["action"],
        correlationId=a["messageId"],
        sender=a["receiver"],
        receiver=a["sender"],
    )
    return assert_reply(
        request,
        envelope(
            context, {"status": "completed", "completedAt": _now(), **message}, signer
        ),
    )


def acknowledge(packet, signer):
    """Persist this receipt with the accepted packet before responding."""
    c = validate_envelope(packet)["context"]
    return validate(
        "Ack",
        sign(
            {
                "ack": {"status": "ACK"},
                "messageId": c["messageId"],
                "receiver": c["receiver"]["partyId"],
                "digest": digest(packet),
                "receivedAt": _now(),
            },
            **{**signer, "purpose": "assertionMethod", "challenge": None},
        ),
    )


def _receipt(response):
    body = response.read(65537)
    if len(body) > 65536:
        raise ProtocolError("PAYLOAD_TOO_LARGE", "Receipt exceeds 64 KiB")
    return json.loads(body.decode("utf-8"))


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def send(endpoint, packet, trust, *, token=None, timeout=15, allow_loopback=False):
    """Send a signed packet to a pre-approved exact URL and authenticate its ACK."""
    url = urlsplit(endpoint)
    c = validate_envelope(packet)["context"]
    if (
        (
            url.scheme != "https"
            and not (
                allow_loopback and url.scheme == "http" and url.hostname == "127.0.0.1"
            )
        )
        or not url.hostname
        or url.username is not None
        or url.fragment
        or url.query
        or not url.path.endswith("/" + c["action"])
    ):
        raise ValueError("Untrusted transport or wrong endpoint")
    headers = {"Content-Type": MEDIA_TYPE, "Idempotency-Key": c["messageId"]}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = Request(endpoint, data=canonicalize(packet), headers=headers, method="POST")
    try:
        with build_opener(_NoRedirect).open(req, timeout=timeout) as response:
            status = response.status
            reply = validate("Ack", _receipt(response))
    except HTTPError as e:
        with e:
            if 300 <= e.code < 400:
                raise ProtocolError("INVALID_CONTEXT", "Redirect refused") from e
            error = validate("Nack", _receipt(e))["error"]
        raise ProtocolError(
            error["code"], error["message"], error.get("pointer", "")
        ) from e
    if (
        status != (200 if c["action"].startswith("on_") else 202)
        or reply["messageId"] != c["messageId"]
        or reply["receiver"] != c["receiver"]["partyId"]
        or reply["digest"] != digest(packet)
        or not verify(reply, **trust)
    ):
        raise ProtocolError(
            "INVALID_SIGNATURE", "Untrusted ACK or wrong receipt binding"
        )
    return reply
