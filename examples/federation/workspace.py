"""Local operator UI for one party. Network data always travels over the separate mTLS listener."""

import argparse
import hashlib
import json
import os
import secrets
import ssl
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread
from urllib.parse import urlsplit

import open_dmrv as sdk
import workflow
from open_dmrv.network import Directory, require
from open_dmrv.rest import DISCOVERY
from participant import Participant
from provision import init, python_anchor, write

HERE = Path(__file__).resolve().parent
FILES = {
    "/": ("workspace.html", "text/html"),
    "/ui.js": ("ui.js", "text/javascript"),
    "/ui.css": ("ui.css", "text/css"),
}


class Workspace:
    def __init__(self, home, pub=None, serial=1, engine="python"):
        self.home = home
        self.minimum = serial
        self.engine = engine
        self.session = secrets.token_urlsafe(32)
        self.lock = Lock()
        self.stop = Event()
        self.p = self.server = self.worker = self.child = None
        if pub is not None:
            self.start(pub, serial)
        elif (home / "active").exists():
            current = int((home / "active").read_text())
            if current >= serial:
                try:
                    self.start(home / f"public-{current}", current)
                except sdk.ProtocolError as exc:
                    if exc.code != "EXPIRED_KEY":
                        raise

    def start(self, pub, serial):
        p = Participant(self.home, pub, serial)
        workflow.configure(p)
        self.directory = json.loads((pub / "directory.json").read_bytes())
        self.config = self.directory["config"]
        self.pub, self.serial = pub, serial
        try:
            if self.engine == "node":
                require(
                    set(p.network.peer(p.party)["roles"])
                    <= {"report", "verify", "attest"}
                )
                self.child = subprocess.Popen(
                    [
                        "node",
                        str(HERE / "node.mjs"),
                        str(self.home),
                        str(pub),
                        str(serial),
                        "serve",
                    ],
                    stdout=subprocess.PIPE,
                    text=True,
                )
                require(
                    self.child.stdout.readline().startswith("ready "),
                    "EVIDENCE_UNAVAILABLE",
                )
            else:
                self.server = p.server()
                Thread(target=self.server.serve_forever, daemon=True).start()

                def pump():
                    while not self.stop.wait(0.35):
                        try:
                            p.dispatch()
                        except sdk.ProtocolError as error:
                            print("Worker:", error.code, flush=True)

                self.worker = Thread(target=pump, daemon=True)
                self.worker.start()
            self.p = p
        except BaseException:
            p.store.close()
            raise

    def close(self):
        self.stop.set()
        if self.server:
            self.server.shutdown()
            self.server.server_close()
        if self.worker:
            self.worker.join()
        if self.child:
            self.child.terminate()
            self.child.wait(timeout=10)
            self.child.stdout.close()
        if self.p:
            self.p.store.close()

    def setup(self, op, data):
        home = self.home
        if op == "init":
            party = data["party"]
            origin = urlsplit(data["origin"])
            require(
                origin.scheme == "https"
                and origin.hostname
                and not (
                    origin.username or origin.path or origin.query or origin.fragment
                )
            )
            require(data["roles"])
            init(home, party)
            write(
                home / "proposal.json",
                {"baseUrl": data["origin"], "roles": data["roles"]},
            )
        if not (home / "party").exists():
            return {"setup": True}
        party = (home / "party").read_text()
        request = json.loads((home / f"{party}.json").read_bytes())
        if (home / "proposal.json").exists():
            request["proposal"] = json.loads((home / "proposal.json").read_bytes())
        if op == "import":
            raw = data["bundle"].encode()
            require(
                secrets.compare_digest(
                    hashlib.sha256(raw).hexdigest(), data["fingerprint"].strip().lower()
                ),
                "DIGEST_MISMATCH",
            )
            package = json.loads(raw)
            doc = package["directory"]
            minimum = self.minimum
            if (home / "active").exists():
                old = int((home / "active").read_text())
                previous = home / f"public-{old}"
                require(
                    package["anchor"]
                    == json.loads((previous / "anchor.json").read_bytes()),
                    "INVALID_SIGNATURE",
                )
                minimum = max(minimum, old + 1)
            directory = Directory(doc, python_anchor(package["anchor"]), party, minimum)
            serial = directory.serial
            if "proposal" in request:
                me = directory.network.peer(party)
                require(
                    me["baseUrl"] == request["proposal"]["baseUrl"]
                    and set(me["roles"]) == set(request["proposal"]["roles"]),
                    "UNAUTHORISED_ROLE",
                )
            pub = home / f"public-{serial}"
            with tempfile.TemporaryDirectory(dir=home) as temp:
                staging = Path(temp) / "verified"
                for filename, value in [
                    ("anchor.json", package["anchor"]),
                    ("directory.json", doc),
                    ("ca.pem", package["ca"].encode()),
                    (party + ".pem", package["certificates"][party].encode()),
                ]:
                    write(staging / filename, value)
                with tempfile.TemporaryDirectory(dir=home) as probe:
                    scratch = Path(probe)
                    for name in ("party", "tls.key", "signing.key"):
                        write(scratch / name, (home / name).read_bytes())
                    check = Participant(scratch, staging, serial)
                    check.store.close()
                    ctx = ssl.create_default_context(cafile=str(staging / "ca.pem"))
                    ctx.load_cert_chain(
                        str(staging / (party + ".pem")), str(home / "tls.key")
                    )
                if pub.exists():
                    require(
                        all(
                            (pub / f.name).read_bytes() == f.read_bytes()
                            for f in staging.iterdir()
                        ),
                        "CONFLICTING_REVISION",
                    )
                else:
                    staging.rename(pub)
                self.start(pub, serial)
                write(Path(temp) / "active", str(serial).encode())
                os.replace(Path(temp) / "active", home / "active")
            return {"connected": True}
        return {
            "setup": True,
            "request": request,
            "fingerprint": hashlib.sha256(sdk.canonicalize(request)).hexdigest(),
        }

    def api(self, op, data):
        if not self.p:
            require(op in ("state", "init", "import"))
            return self.setup(op, data)
        p = self.p
        if op == "discover":
            return p.call(data["party"], DISCOVERY)
        if op == "state":
            return {
                "party": p.party,
                "engine": self.engine,
                "config": self.config,
                "serial": p.directory.serial,
                "expires": p.directory.expires_at,
                "keys": [
                    {k: v for k, v in key.items() if k != "publicKey"}
                    for key in self.directory["keys"]
                ],
                "health": "offline"
                if self.child and self.child.poll() is not None
                else "online",
                **self.local_state(),
            }
        if op == "audit":
            return p.store.audit()
        if op == "retry":
            p.exchange.retry(data["id"])
            return {}
        return self.operate(op, data)

    def local_state(self):
        return workflow.local_state(self.p)

    def operate(self, op, data):
        return workflow.operate(self, op, data)

    def ui(self, port):
        ws = self

        class Local(BaseHTTPRequestHandler):
            def send(self, status, data, mime="application/json"):
                if not isinstance(data, bytes):
                    data = sdk.canonicalize(data)
                self.send_response(status)
                self.send_header("Content-Type", mime + "; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header(
                    "Content-Security-Policy",
                    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
                )
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                if self.headers.get("Host") != host or self.path not in FILES:
                    return self.send(404, {})
                filename, mime = FILES[self.path]
                self.send(200, (HERE / filename).read_bytes(), mime)

            def do_POST(self):
                if (
                    self.headers.get("Host") != host
                    or self.headers.get("Origin") != "http://" + host
                    or not secrets.compare_digest(
                        self.headers.get("X-Workspace", ""), ws.session
                    )
                    or self.headers.get("Content-Type") != "application/json"
                    or "Transfer-Encoding" in self.headers
                    or self.path != "/operator"
                ):
                    return self.send(403, {"error": "Local session required"})
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    require(0 < size <= 4194304, "PAYLOAD_TOO_LARGE")
                    data = json.loads(self.rfile.read(size))
                    with ws.lock:
                        result = ws.api(data["op"], data)
                except sdk.ProtocolError as e:
                    return self.send(400, {"error": e.code})
                except (OSError, subprocess.SubprocessError):
                    return self.send(
                        503,
                        {
                            "error": "Service unavailable. Check address, certificate and connectivity."
                        },
                    )
                except (KeyError, TypeError, ValueError, StopIteration, AttributeError):
                    return self.send(
                        400,
                        {
                            "error": "Invalid or stale input. Refresh and check the fields."
                        },
                    )
                self.send(200, result)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", port), Local)
        host = f"127.0.0.1:{server.server_port}"
        self.url = f"http://{host}/#{ws.session}"
        return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("--public", type=Path)
    parser.add_argument("--serial", type=int, default=1)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--engine", choices=["python", "node"], default="python")
    parser.add_argument("--managed", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    ws = Workspace(args.home, args.public, args.serial, args.engine)
    try:
        with ws.ui(args.port) as ui:
            print("Workspace:", ws.url, flush=True)
            if args.managed:
                Thread(
                    target=ui.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
                ).start()
                try:
                    sys.stdin.readline()
                finally:
                    ui.shutdown()
            else:
                ui.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ws.close()
