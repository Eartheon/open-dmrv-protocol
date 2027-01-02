"""FastAPI ingress and a separate durable delivery worker for the loopback trial."""

import asyncio
import ssl
from hashlib import sha256
from uuid import uuid4

import uvicorn
from fastapi import FastAPI, Request, Response
from open_dmrv import ProtocolError, digest
from open_dmrv.client import Client, Provider, Target
from open_dmrv.rest import LIMIT, handle
from uvicorn.protocols.http.h11_impl import H11Protocol


class MutualTLS(H11Protocol):
    """Uvicorn-specific bridge: ASGI does not guarantee access to the TLS peer."""

    def connection_made(self, transport):
        super().connection_made(transport)
        leaf = transport.get_extra_info("ssl_object").getpeercert(binary_form=True)
        fingerprint = "sha256:" + sha256(leaf).hexdigest()
        app = self.app

        async def authenticated(scope, receive, send):
            scope["client_fingerprint"] = fingerprint
            await app(scope, receive, send)

        self.app = authenticated


def server(p, origins, received):
    app = FastAPI(
        docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False
    )

    @app.post("/{path:path}")
    async def ingress(request: Request):
        headers, scope = request.headers, request.scope
        # Bind to the actual listening port. Never construct the origin from forwarded headers.
        origin = origins[scope["server"][1]]
        if (
            headers.getlist("host") != [origin[8:]]
            or scope["query_string"]
            or "transfer-encoding" in headers
            or "content-encoding" in headers
            or any(
                len(headers.getlist(k)) != 1
                for k in ("content-length", "content-type", "idempotency-key")
            )
        ):
            return Response(status_code=400)
        if int(headers["content-length"]) > LIMIT:
            return Response(status_code=413)
        try:
            peer = p.network.certificate_party(scope["client_fingerprint"])
        except ProtocolError:
            return Response(status_code=403)
        path = scope["raw_path"].decode("ascii")
        status, content_type, body = handle(
            p.exchange,
            "POST",
            path,
            peer,
            await request.body(),
            headers["content-type"],
            headers["idempotency-key"],
            origin=origin,
        )
        if status == 200:
            received.append(origin + path)
        return Response(
            body,
            status,
            headers={"Content-Type": content_type, "Cache-Control": "no-store"},
        )

    return uvicorn.Server(
        uvicorn.Config(
            app,
            http=MutualTLS,
            ws="none",
            proxy_headers=False,
            log_level="warning",
            ssl_certfile=p.credentials["cert"],
            ssl_keyfile=p.credentials["key"],
            ssl_ca_certs=p.credentials["ca"],
            ssl_cert_reqs=ssl.CERT_REQUIRED,
        )
    )


async def worker(p, submissions):
    provider = Provider(p.exchange)
    sent = []
    while (
        not submissions.done()
        or len(sent) < 2
        or not all(p.exchange.status(key)["receipt"] for key in sent)
    ):
        for request in provider.pending("verify"):
            # A routing demonstration cannot substantiate the synthetic claim.
            sent.append(
                provider.respond_to_verification(
                    request,
                    {
                        "claim": request["message"]["claim"],
                        "verificationScope": request["message"]["verificationScope"],
                        "independentOf": [request["context"]["sender"]["partyId"]],
                        "procedure": "urn:example:routing-only",
                        "outcome": "unable_to_verify",
                        "findings": [
                            {
                                "code": "DEMO",
                                "severity": "information",
                                "message": "No evidence supplied.",
                            }
                        ],
                    },
                )
            )
        await asyncio.to_thread(p.dispatch)
        await asyncio.sleep(0.05)


async def submit(p):
    client = Client(p.exchange)
    urls = p.network.peer(p.party)["callbackEndpoints"]["on_verify"]
    for override in (None, urls[1]):
        job = client.verify(
            Target(provider="express", activity_id=uuid4().urn, subjects=["demo"]),
            claim={"id": uuid4().urn, "digest": digest("synthetic")},
            verification_scope=["authenticity"],
            callback_uri=override,
        )
        await job.wait_for_acknowledgement()
        result = await job.wait_for_result()
        assert result["outcome"] == "unable_to_verify"
