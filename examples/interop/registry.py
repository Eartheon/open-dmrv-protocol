"""One-shot local registrar for the cross-language SDK exercise."""

import json
import sys
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from uuid import uuid4

import open_dmrv as dmrv

bootstrap = json.load(sys.stdin)
trust = {
    "public_key": bootstrap["publicKey"],
    "domain": "lab.example",
    "verification_method": "urn:lab:implementer#1",
}
keys = dmrv.keypair()
signer = {
    "private_key": keys["private_key"],
    "verification_method": "urn:lab:registry#1",
    "domain": "lab.example",
}


class Registry(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/register" or self.headers["Content-Type"] != dmrv.MEDIA_TYPE:
            self.send_error(400)
            return
        packet = dmrv.verify_envelope(
            json.loads(self.rfile.read(int(self.headers["Content-Length"]))),
            trust,
            "register",
        )
        c = packet["context"]
        if (
            self.headers["Idempotency-Key"] != c["messageId"]
            or c["profile"] != "core"
            or c["sender"]
            != {"partyId": "implementer", "agentId": "node", "role": "implement"}
            or c["receiver"]
            != {"partyId": "registry", "agentId": "python", "role": "register"}
            or c["callbackUri"] != "https://implementer.example/on_register"
            or packet["message"]["registrations"][0]["object"]["id"] != c["activityId"]
        ):
            self.send_error(400)
            return
        self.server.packet = packet
        self.send_response(202)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(dmrv.canonicalize(dmrv.acknowledge(packet, signer)))


with HTTPServer(("127.0.0.1", 0), Registry) as server:
    server.timeout = 15
    print(
        json.dumps({"publicKey": keys["public_key"], "port": server.server_port}),
        flush=True,
    )
    server.handle_request()
    request = server.packet

activity = request["context"]["activityId"]
record = dmrv.sign(
    {
        "type": "RegistrationResult",
        "id": uuid4().urn,
        "issuer": "registry",
        "issuedAt": datetime.now(UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z"),
        "activityId": activity,
        "objectId": activity,
        "status": "accepted",
    },
    **signer,
)
reply = dmrv.callback(request, {"registrationResults": [record]}, signer)
dmrv.send(
    f"http://127.0.0.1:{bootstrap['port']}/on_register",
    reply,
    trust,
    allow_loopback=True,
)
