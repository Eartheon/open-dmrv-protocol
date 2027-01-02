"""Single-machine simulation of separate LAN homes. Never use real keys here."""

import argparse
import json
import shutil
import socket
import subprocess
import sys
import tempfile
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from threading import Event

from provision import init, issue

HERE = Path(__file__).resolve().parent


@dataclass
class Service:
    party: str
    engine: str
    command: list
    process: subprocess.Popen | None = None
    url: str = ""

    def start(self):
        self.process = subprocess.Popen(
            self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
        )
        ready = self.process.stdout.readline().strip()
        if not ready.startswith("Workspace: http://127.0.0.1:"):
            raise RuntimeError(f"{self.party} failed to start")
        self.url = ready.split(" ", 1)[1]

    def close(self):
        if self.process:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=25)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
                raise
            finally:
                self.process.stdout.close()
                self.process = None


def lab(root, stack, base=0):
    config = json.loads((HERE / "workspace-lan.json").read_bytes())
    parties = [p["partyId"] for p in config["participants"]]
    (root / "enroll").mkdir()
    with ExitStack() as ports:
        for member in config["participants"]:
            party = member["partyId"]
            sock = ports.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            member["baseUrl"] = f"https://127.0.0.1:{sock.getsockname()[1]}"
            if party == "implementer":
                member["callbackEndpoints"] = {
                    "on_verify": [
                        member["baseUrl"] + "/on_verify",
                        member["baseUrl"] + "/projects/review/on_verify",
                    ]
                }
            init(root / party, party)
            shutil.copy(root / party / f"{party}.json", root / "enroll")
        issue(root / "admin", config, root / "enroll", 1)
    actors = {}
    for i, party in enumerate(parties):
        engine = "node" if party in ("assurance", "reporter") else "python"
        ws = Service(
            party,
            engine,
            [
                sys.executable,
                str(HERE / "workspace.py"),
                str(root / party),
                "--public",
                str(root / "admin/public-1"),
                "--engine",
                engine,
                "--port",
                str(base + i if base else 0),
                "--managed",
            ],
        )
        actors[party] = ws
        stack.callback(ws.close)
        ws.start()
    return actors


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8800)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp, ExitStack() as stack:
        actors = lab(Path(temp), stack, args.port)
        print(
            "Temporary lab. Open each private link in a separate tab. Ctrl+C stops all participants."
        )
        for party, ws in actors.items():
            print(f"{party:14s} {ws.url}", flush=True)
        try:
            Event().wait()
        except KeyboardInterrupt:
            pass
