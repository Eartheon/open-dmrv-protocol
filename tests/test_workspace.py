import hashlib
import json
import socket
import sys
import unittest
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

HERE = Path(__file__).resolve().parents[1] / "examples/federation"
sys.path.insert(0, str(HERE))
from provision import issue
from workspace import Workspace


def operator(ws, op, *, token=None, origin_header=None, **fields):
    url, session = ws.url.split("/#")
    client = HTTPConnection(url.split("//")[1], timeout=20)
    try:
        client.request(
            "POST",
            "/operator",
            json.dumps({"op": op, **fields}),
            {
                "Origin": origin_header or url,
                "X-Workspace": token or session,
                "Content-Type": "application/json",
            },
        )
        response = client.getresponse()
        return response.status, json.loads(response.read())
    finally:
        client.close()


class WorkspaceTest(unittest.TestCase):
    def test_onboard(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        home = root / "mine"
        ws = Workspace(home)
        self.addCleanup(ws.close)
        server = ws.ui(0)
        self.addCleanup(server.server_close)
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.assertEqual(operator(ws, "state", token="bad")[0], 403)
        self.assertEqual(
            operator(ws, "state", origin_header="http://other.example")[0], 403
        )
        config = json.loads((HERE / "lan.json").read_bytes())
        peer = config["participants"][0]
        config.update(participants=[peer], authorities=[])
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            peer["baseUrl"] = f"https://127.0.0.1:{sock.getsockname()[1]}"
        code, state = operator(
            ws,
            "init",
            party=peer["partyId"],
            origin=peer["baseUrl"],
            roles=peer["roles"],
        )
        self.assertEqual(code, 200)
        self.assertNotIn("PRIVATE KEY", json.dumps(state))
        issue(root / "admin", config, home, 1)
        raw = (root / "admin/public-1/workspace.json").read_bytes()
        self.assertEqual(
            operator(ws, "import", bundle=raw.decode(), fingerprint="a" * 64)[0], 400
        )
        self.assertEqual(
            operator(
                ws,
                "import",
                bundle=raw.decode(),
                fingerprint=hashlib.sha256(raw).hexdigest(),
            )[0],
            200,
        )
        code, state = operator(ws, "state")
        self.assertEqual(state["party"], "implementer")
        self.assertNotIn("PRIVATE KEY", json.dumps(state))
        self.assertEqual(
            operator(ws, "discover", party="implementer")[1]["partyId"], "implementer"
        )
