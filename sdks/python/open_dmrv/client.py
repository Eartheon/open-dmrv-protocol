"""Typed core operations over the durable exchange. Run the delivery worker separately."""

import asyncio
import math
from dataclasses import dataclass
from typing import Any, Generic, Literal, NotRequired, TypedDict, TypeVar, overload
from uuid import uuid4

from . import ProtocolError, _now, callback, envelope, sign
from .assurance import basis
from .delivery import Exchange
from .network import require
from .reservations import decline

Document = dict[str, Any]
Verb = Literal["register", "monitor", "report", "verify", "attest"]


class Reference(TypedDict):
    id: str
    digest: str


class Method(TypedDict):
    id: str
    version: str


class Period(TypedDict):
    start: str
    end: str


class Observation(TypedDict):
    temporal: Period
    spatial: Document
    phenomena: list[str]


class Registration(TypedDict):
    kind: str
    object: Document


class Entry(TypedDict):
    kind: str
    issuer: str
    reference: Reference
    record: NotRequired[Document]


class Bundle(TypedDict):
    type: Literal["AssuranceBundle"]
    mode: Literal["hybrid", "referenced", "embedded"]
    entries: list[Entry]


class Message(TypedDict):
    assurance: NotRequired[Bundle]


class RegisterInput(Message):
    registrations: list[Registration]


class MonitorInput(Message):
    registration: Reference
    observationRequest: Observation


class ReportInput(Message):
    evidence: list[Reference]
    methodologies: list[Method]
    claimTypes: list[str]


class VerifyInput(Message):
    claim: Reference
    verificationScope: list[str]


class AttestInput(Message):
    claim: Reference
    verificationResult: Reference


M = TypeVar("M")


class Request(TypedDict, Generic[M]):
    context: Document
    message: M
    proof: Document


class Receipt(TypedDict):
    ack: dict[str, Literal["ACK"]]
    messageId: str
    receiver: str
    digest: str
    receivedAt: str
    proof: Document


class Delivery(TypedDict):
    receipt: Receipt | None
    state: Literal["received", "queued", "sending", "waiting", "complete", "dead"]
    attempts: int
    due: int
    error: str | None


class Asset(Reference):
    name: str
    mediaType: str
    custodian: str
    sizeBytes: int
    accessService: str
    roles: NotRequired[list[str]]
    license: NotRequired[str]
    accessPolicy: NotRequired[str]


class Subject(TypedDict):
    type: str
    ids: list[str]


class Statement(TypedDict):
    predicate: str
    object: Document


class Finding(TypedDict):
    code: str
    message: str
    severity: Literal["information", "qualification", "error"]
    pointer: NotRequired[str]


@dataclass(frozen=True, kw_only=True)
class Target:
    provider: str
    activity_id: str
    subjects: list[str]
    transaction_id: str | None = None
    assurance: Bundle | None = None


class Revision(TypedDict, total=False):
    revisionOf: str
    supersedes: str
    revisionReason: str


class RegistrationDecision(Revision):
    objectId: str
    status: Literal["accepted", "accepted_with_conditions", "rejected"]
    reservationRequest: NotRequired[Document]
    reservation: NotRequired[Document]


class Manifest(Revision):
    registration: Reference
    subjects: list[str]
    temporal: Period
    assets: list[Asset]
    limitations: list[str]


class Claim(Revision):
    type: list[str]
    subject: Subject
    temporal: Period
    methodologyReference: Method
    statement: Statement
    evidence: list[Reference]
    limitations: list[str]


class Assessment(Revision):
    claim: Reference
    procedure: str
    independentOf: list[str]
    verificationScope: list[str]
    outcome: Literal[
        "verified",
        "verified_with_qualifications",
        "changes_requested",
        "rejected",
        "unable_to_verify",
    ]
    findings: list[Finding]


class Endorsement(Revision):
    claim: Reference
    verificationResult: Reference
    scope: str
    decision: Literal["endorsed", "endorsed_with_qualifications", "declined"]


class Signed(TypedDict):
    id: str
    activityId: str
    issuer: str
    issuedAt: str
    proof: Document
    periodId: NotRequired[str]
    basis: NotRequired[str]


class RegistrationResult(Signed, RegistrationDecision):
    type: Literal["RegistrationResult"]


class EvidenceManifest(Signed, Manifest):
    type: Literal["EvidenceManifest"]


class SignedClaim(Signed, Claim):
    pass


class VerificationResult(Signed, Assessment):
    type: Literal["VerificationResult"]


class Attestation(Signed, Endorsement):
    type: Literal["Attestation"]


FIELDS = {
    "register": "registrationResults",
    "monitor": "evidenceManifest",
    "report": "claim",
    "verify": "verificationResult",
    "attest": "attestation",
}
T = TypeVar("T")


class Submission(Generic[T]):
    def __init__(self, exchange: Exchange, key: str):
        self.exchange, self.id = exchange, key

    def status(self) -> Delivery:
        return self.exchange.status(self.id)

    def result(self) -> T | None:
        reply = self.exchange.reply(self.id)
        if not reply:
            return None
        m = reply["message"]
        if m["status"] == "failed":
            raise ProtocolError(m["error"]["code"], m["error"]["message"])
        return m[FIELDS[reply["context"]["action"].removeprefix("on_")]]

    async def _wait(self, read, timeout):
        require(math.isfinite(timeout) and timeout >= 0, "INVALID_CONTEXT")
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while True:
            result = read()
            if result:
                return result
            require(self.status()["state"] != "dead", "CALLBACK_DELIVERY_FAILED")
            left = end - loop.time()
            require(left > 0, "PROCESSING_TIMEOUT")
            await asyncio.sleep(min(0.15, left))

    async def wait_for_acknowledgement(self, timeout: float = 30) -> Receipt:
        return await self._wait(lambda: self.status()["receipt"], timeout)

    async def wait_for_result(self, timeout: float = 30) -> T:
        return await self._wait(self.result, timeout)


class Client:
    def __init__(self, exchange: Exchange):
        self.exchange = exchange

    def _submit(self, action, target, callback_uri=None, **message):
        x = self.exchange
        ctx = x.store.directory.network.context(
            target.provider,
            action,
            target.activity_id,
            target.transaction_id or uuid4().urn,
            target.subjects,
            callback_uri,
        )
        if target.assurance is not None:
            require(target.transaction_id, "INVALID_CONTEXT")
            ctx["profile"] = "assurance-v1"
            message["assurance"] = target.assurance
        return Submission(x, x.enqueue(envelope(ctx, message, x.signer)))

    def register(
        self,
        target: Target,
        *,
        registrations: list[Registration],
        callback_uri: str | None = None,
    ) -> Submission[list[RegistrationResult]]:
        return self._submit(
            "register", target, callback_uri, registrations=registrations
        )

    def monitor(
        self,
        target: Target,
        *,
        registration: Reference,
        observation_request: Observation,
        callback_uri: str | None = None,
    ) -> Submission[EvidenceManifest]:
        return self._submit(
            "monitor",
            target,
            callback_uri,
            registration=registration,
            observationRequest=observation_request,
        )

    def report(
        self,
        target: Target,
        *,
        evidence: list[Reference],
        methodologies: list[Method],
        claim_types: list[str],
        callback_uri: str | None = None,
    ) -> Submission[SignedClaim]:
        return self._submit(
            "report",
            target,
            callback_uri,
            evidence=evidence,
            methodologies=methodologies,
            claimTypes=claim_types,
        )

    def verify(
        self,
        target: Target,
        *,
        claim: Reference,
        verification_scope: list[str],
        callback_uri: str | None = None,
    ) -> Submission[VerificationResult]:
        return self._submit(
            "verify",
            target,
            callback_uri,
            claim=claim,
            verificationScope=verification_scope,
        )

    def attest(
        self,
        target: Target,
        *,
        claim: Reference,
        verification_result: Reference,
        callback_uri: str | None = None,
    ) -> Submission[Attestation]:
        return self._submit(
            "attest",
            target,
            callback_uri,
            claim=claim,
            verificationResult=verification_result,
        )


class Provider:
    def __init__(self, exchange: Exchange):
        self.exchange = exchange

    @overload
    def pending(self, action: Literal["register"]) -> list[Request[RegisterInput]]: ...
    @overload
    def pending(self, action: Literal["monitor"]) -> list[Request[MonitorInput]]: ...
    @overload
    def pending(self, action: Literal["report"]) -> list[Request[ReportInput]]: ...
    @overload
    def pending(self, action: Literal["verify"]) -> list[Request[VerifyInput]]: ...
    @overload
    def pending(self, action: Literal["attest"]) -> list[Request[AttestInput]]: ...
    def pending(self, action: Verb) -> list[Any]:
        return [p for p in self.exchange.inbox() if p["context"]["action"] == action]

    def decline(self, request: Request[Any], reason: str) -> str:
        self.exchange.store.directory.authenticate(request)
        return self.exchange.enqueue(decline(request, reason, self.exchange.signer))

    def _respond(self, action, request, data):
        x, c = self.exchange, request["context"]
        require(c["action"] == action, "INVALID_CONTEXT")
        x.store.directory.authenticate(request)

        def issue(record):
            result = {
                **record,
                "id": record.get("id", uuid4().urn),
                "issuer": x.store.id,
                "activityId": c["activityId"],
                "issuedAt": _now(),
            }
            if action != "report":
                result["type"] = {
                    "register": "RegistrationResult",
                    "monitor": "EvidenceManifest",
                    "verify": "VerificationResult",
                    "attest": "Attestation",
                }[action]
            if c["profile"] == "assurance-v1":
                result.update(
                    periodId=c["transactionId"],
                    basis=basis(request["message"]["assurance"]),
                )
            return sign(result, **x.signer)

        output = [issue(o) for o in data] if action == "register" else issue(data)
        return x.enqueue(callback(request, {FIELDS[action]: output}, x.signer))

    def respond_to_registration(
        self, request: Request[RegisterInput], results: list[RegistrationDecision]
    ) -> str:
        return self._respond("register", request, results)

    def respond_to_monitoring(
        self, request: Request[MonitorInput], result: Manifest
    ) -> str:
        return self._respond("monitor", request, result)

    def respond_to_report(self, request: Request[ReportInput], result: Claim) -> str:
        return self._respond("report", request, result)

    def respond_to_verification(
        self, request: Request[VerifyInput], result: Assessment
    ) -> str:
        return self._respond("verify", request, result)

    def respond_to_attestation(
        self, request: Request[AttestInput], result: Endorsement
    ) -> str:
        return self._respond("attest", request, result)
