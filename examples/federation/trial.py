"""Run an isolated mutual TLS lab, including a lost connection and competing applications."""

import json
import shutil
import socket
import ssl
import subprocess
import tempfile
from contextlib import ExitStack
from pathlib import Path
from threading import Thread

from open_dmrv.rest import DISCOVERY
from participant import Participant
from provision import init, issue

HERE = Path(__file__).resolve().parent


def trial(root, stack):
    root_spec = HERE.parents[1]
    contract = (
        root_spec / "protocol" if (root_spec / "protocol").is_dir() else root_spec
    )
    config = json.loads((contract / "v0.3.0/network.example.json").read_bytes())
    parties = ("implementer", "second", "registry", "alternate", "land")
    config["participants"] = [
        p for p in config["participants"] if p["partyId"] in parties
    ]
    (root / "enrollment").mkdir()
    with ExitStack() as ports:
        for member in config["participants"]:
            party = member["partyId"]
            sock = ports.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            member["baseUrl"] = f"https://127.0.0.1:{sock.getsockname()[1]}"
            init(root / party, party)
            shutil.copy(root / party / f"{party}.json", root / "enrollment")
        issue(root / "admin", config, root / "enrollment", 1)
    pub = root / "admin/public-1"

    def node(party, *args):
        return ["node", str(HERE / "node.mjs"), str(root / party), str(pub), "1", *args]

    def run(party, *args):
        return subprocess.check_output(
            node(party, *args), text=True, timeout=25
        ).strip()

    def stop(child):
        child.terminate()
        child.wait(timeout=10)
        child.stdout.close()

    def start(party):
        child = subprocess.Popen(
            node(party, "listen"), stdout=subprocess.PIPE, text=True
        )
        stack.callback(stop, child)
        assert child.stdout.readline().startswith("ready ")

    def serve(p):
        server = stack.enter_context(p.server())
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        stack.callback(thread.join)
        stack.callback(server.shutdown)

    members = {party: Participant(root / party, pub, 1) for party in parties}
    for p in members.values():
        stack.callback(p.store.close)
    first, second, registry, alternate, land = members.values()
    start(first.party)
    start(second.party)
    serve(land)
    serve(alternate)
    assert registry.call(first.party, DISCOVERY)["partyId"] == first.party
    # CA trust alone must not be sufficient for a participant connection.
    ctx = ssl.create_default_context(cafile=str(pub / "ca.pem"))
    host, port = first.network.peer(first.party)["baseUrl"].split("//")[1].split(":")
    try:
        with (
            socket.create_connection((host, int(port)), timeout=5) as conn,
            ctx.wrap_socket(conn, server_hostname=host) as tls,
        ):
            tls.sendall(b"GET /.well-known/open-dmrv HTTP/1.0\r\n\r\n")
            assert not tls.recv(1)
    except (ssl.SSLError, ConnectionResetError):
        pass
    key = run(first.party, "register", registry.party, "opaque-42")
    assert run(first.party, "dispatch") == "queued"
    assert first.exchange.status(key)["attempts"] == 1
    serve(registry)
    assert (
        json.loads(run(first.party, "discover", registry.party))["partyId"]
        == registry.party
    )
    first.store.db.execute("UPDATE dmrv_mail SET due=0 WHERE id=?", (key,))
    for developer, registrar, expected in [
        (first, registry, "accepted"),
        (second, alternate, "rejected"),
    ]:
        if developer is second:
            key = run(second.party, "register", alternate.party, "opaque-42")
        assert run(developer.party, "dispatch") == "waiting"
        assert developer.exchange.status(key)["receipt"]["receiver"] == registrar.party
        pending = registrar.exchange.inbox()
        assert len(pending) == 1 and pending[0]["context"]["messageId"] == key
        reply = registrar.decide(key)
        assert registrar.dispatch() == "complete"
        assert (
            registrar.exchange.status(reply)["receipt"]["receiver"] == developer.party
        )
        response = json.loads(run(developer.party, "inbox"))[0]
        assert (
            response["message"]["status"] == "completed"
            and response["context"]["correlationId"] == key
        )
        assert developer.exchange.status(key)["state"] == "complete"
        decision = response["message"]["registrationResults"][0]
        assert decision["status"] == expected
        assert decision["reservation"]["decision"] == (
            "reserved" if developer is first else "conflict"
        )
    print(
        "Mutual TLS: discovery, client authentication, outage recovery, registration, conflict and callbacks passed."
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp, ExitStack() as stack:
        trial(Path(temp), stack)
