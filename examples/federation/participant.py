"""Private lab only. Keep operator commands local and use synthetic records."""

import argparse
import json
import ssl
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from urllib.parse import urlsplit
from uuid import uuid4

import open_dmrv as sdk
from open_dmrv.delivery import Exchange
from open_dmrv.network import Directory, check, require
from open_dmrv.reservations import decline, verify_reservation
from open_dmrv.rest import DISCOVERY, LIMIT, deliver, handle, https_call
from open_dmrv.state import Store
from provision import python_anchor


class Participant:
    def __init__(self, home, pub, serial):
        self.party = (home / "party").read_text()
        anchor = python_anchor(json.loads((pub / "anchor.json").read_bytes()))
        self.directory = Directory(
            json.loads((pub / "directory.json").read_bytes()),
            anchor,
            self.party,
            serial,
        )
        self.network = self.directory.network
        self.credentials = {
            "ca": str(pub / "ca.pem"),
            "cert": str(pub / f"{self.party}.pem"),
            "key": str(home / "tls.key"),
        }
        leaf = ssl.PEM_cert_to_DER_cert(Path(self.credentials["cert"]).read_text())
        require(
            self.network.certificate_party("sha256:" + sha256(leaf).hexdigest())
            == self.party
        )
        self.signer = {
            "domain": self.network.proof_domain,
            "verification_method": f"urn:dmrv:lan:{self.party}#1",
            "private_key": (home / "signing.key").read_text(),
        }
        self.directory.discover(self.party, self.network.capabilities(self.signer))
        self.store = Store(home / "mail.sqlite", self.directory)
        self.exchange = Exchange(self.store, self.signer)
        self.resources = {}

    def call(self, party, path, doc=None):
        status, result = https_call(
            self.directory, party, path, doc, **self.credentials
        )
        require(status == 200, "INVALID_CONTEXT")
        return result

    def approve(self, packet, *, decision_only=False):
        c = packet["context"]
        require(
            c["action"] == "register" and len(packet["message"]["registrations"]) == 1
        )
        obj = packet["message"]["registrations"][0]["object"]
        scope = check("ClaimScope", obj.get("scope"))
        require(
            scope["subjects"] == c["subjects"]
            and obj["id"] == c["activityId"]
            and scope["start"] <= scope["end"]
        )
        coordinator = self.network.coordinator(scope["namespace"])
        # Save the exact signed operation before I/O so a lost response can be recovered.
        with self.store.transaction():
            q = self.store.get("approval", c["messageId"])
            if not q:
                q = sdk.sign(
                    {
                        "type": "ReservationRequest",
                        "issuer": self.party,
                        "coordinator": coordinator,
                        "id": uuid4().urn,
                        "operation": "reserve",
                        "applicationDigest": sdk.digest(packet),
                        "scope": scope,
                    },
                    **self.signer,
                )
                self.store.put("approval", c["messageId"], q)
        result = self.call(coordinator, "/scope/reservations", q)
        verify_reservation(self.directory, q, result)
        accepted = result["decision"] == "reserved"
        if accepted:
            confirm = sdk.sign(
                {**q, "id": uuid4().urn, "operation": "confirm", "previous": q["id"]},
                **self.signer,
            )
            current = self.call(coordinator, "/scope/reservations", confirm)
            require(current["decision"] == "active", "CONFLICTING_REVISION")
        if decision_only:
            return {
                "objectId": obj["id"],
                "status": "accepted" if accepted else "rejected",
                "reservationRequest": q,
                "reservation": result,
            }
        record = sdk.sign(
            {
                "type": "RegistrationResult",
                "issuer": self.party,
                "issuedAt": sdk._now(),
                "id": uuid4().urn,
                "activityId": c["activityId"],
                "objectId": obj["id"],
                "status": "accepted" if accepted else "rejected",
                "reservationRequest": q,
                "reservation": result,
            },
            **self.signer,
        )
        return sdk.callback(packet, {"registrationResults": [record]}, self.signer)

    def decide(self, key, reason=None):
        packet = next(
            p for p in self.exchange.inbox() if p["context"]["messageId"] == key
        )
        self.directory.authenticate(packet)
        reply = (
            self.approve(packet)
            if reason is None
            else decline(packet, reason, self.signer)
        )
        return self.exchange.enqueue(reply)

    def dispatch(self):
        return deliver(self.exchange, lambda _: self.credentials)

    def server(self, bind=None):
        participant = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                try:
                    fp = (
                        "sha256:"
                        + sha256(self.connection.getpeercert(True)).hexdigest()
                    )
                    peer = participant.network.certificate_party(fp)
                    size = int(self.headers.get("Content-Length", "0"))
                    if (
                        not 0 <= size <= LIMIT
                        or "Transfer-Encoding" in self.headers
                        or "Content-Encoding" in self.headers
                    ):
                        return self.send_error(413)
                    if any(
                        len(self.headers.get_all(k, [])) > 1
                        for k in ("Content-Length", "Content-Type", "Idempotency-Key")
                    ):
                        return self.send_error(400)
                    body = self.rfile.read(size)
                    require(len(body) == size)
                    status, mime, data = handle(
                        participant.exchange,
                        self.command,
                        self.path,
                        peer,
                        body,
                        self.headers.get("Content-Type"),
                        self.headers.get("Idempotency-Key"),
                        **participant.resources,
                    )
                except (sdk.ProtocolError, ValueError):
                    return self.send_error(401)
                self.send_response(status)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST

            def log_message(self, *args):
                pass

        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.load_verify_locations(self.credentials["ca"])
        ctx.load_cert_chain(self.credentials["cert"], self.credentials["key"])

        class Server(ThreadingHTTPServer):
            def get_request(self):
                sock, address = super().get_request()
                sock.settimeout(15)
                return ctx.wrap_socket(
                    sock, server_side=True, do_handshake_on_connect=False
                ), address

        url = urlsplit(self.network.peer(self.party)["baseUrl"])
        return Server((bind or url.hostname, url.port or 443), Handler)

    def serve(self, bind):
        stop = Event()

        def pump():
            while not stop.wait(0.5):
                try:
                    self.dispatch()
                except sdk.ProtocolError as exc:
                    print(exc.code, flush=True)

        with self.server(bind) as server:
            worker = Thread(target=pump, daemon=True)
            worker.start()
            print("ready", server.server_address, flush=True)
            try:
                server.serve_forever()
            finally:
                stop.set()
                worker.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("public", type=Path)
    parser.add_argument("serial", type=int)
    parser.add_argument(
        "command",
        choices=[
            "serve",
            "discover",
            "approve",
            "decline",
            "inbox",
            "dispatch",
            "problems",
            "retry",
            "status",
            "consume",
            "audit",
            "verify",
            "replace",
        ],
    )
    parser.add_argument("args", nargs="*")
    opts = parser.parse_args()
    p = Participant(opts.home, opts.public, opts.serial)
    try:
        x = p.exchange

        def verify(party):
            # Deliberately unresolved synthetic claim for testing a verifier's refusal.
            c = p.network.context(
                party, "verify", uuid4().urn, uuid4().urn, ["alias-42"]
            )
            return x.enqueue(
                sdk.envelope(
                    c,
                    {
                        "claim": {"id": uuid4().urn, "digest": sdk.digest("sample")},
                        "verificationScope": ["authenticity"],
                    },
                    p.signer,
                )
            )

        commands = {
            "serve": lambda bind=None: p.serve(bind),
            "discover": lambda party: p.call(party, DISCOVERY),
            "approve": lambda key: p.decide(key),
            "decline": lambda key, reason: p.decide(key, reason),
            "inbox": x.inbox,
            "dispatch": p.dispatch,
            "problems": x.problems,
            "retry": x.retry,
            "status": x.status,
            "consume": x.consume,
            "audit": p.store.audit,
            "verify": verify,
            "replace": x.replace,
        }
        print(json.dumps(commands[opts.command](*opts.args), indent=2))
    finally:
        p.store.close()
