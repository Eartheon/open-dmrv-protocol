"""Provision two temporary peers and run real HTTPS exchanges in both directions."""

import asyncio
import shutil
import socket
import sys
import tempfile
from contextlib import ExitStack
from pathlib import Path

from fastapi_peer import server, submit, worker
from open_dmrv import MEDIA_TYPE, VERSION
from open_dmrv.network import RELEASE

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "federation"))
from participant import Participant
from provision import init, issue


async def trial(root, stack):
    config = {
        "release": RELEASE,
        "version": VERSION,
        "mediaType": MEDIA_TYPE,
        "domain": "agriculture",
        "proofDomain": "callbacks.example",
        "authorities": [],
        "participants": [],
    }
    enrollment = root / "enroll"
    enrollment.mkdir()
    sockets = {}
    for party in ("fastapi", "express"):
        init(root / party, party)
        shutil.copy(root / party / f"{party}.json", enrollment)
        sockets[party] = []
        origins = []
        for _ in range(2):
            sock = stack.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            sockets[party].append(sock)
            origins.append(f"https://127.0.0.1:{sock.getsockname()[1]}")
        config["participants"].append(
            {
                "partyId": party,
                "organizationId": party,
                "agentId": party + "-api",
                "baseUrl": origins[0],
                "actions": ["verify", "on_verify"],
                "roles": ["implement", "verify"],
                "profiles": ["core"],
                "callbackEndpoints": {
                    "on_verify": [
                        origins[0] + "/v1/reviews",
                        origins[1] + "/project-42/on_verify",
                    ]
                },
            }
        )
    issue(root / "admin", config, enrollment, 1)
    pub = root / "admin/public-1"
    peer = Participant(root / "fastapi", pub, 1)
    stack.callback(peer.store.close)
    received = []
    ports = {sock.getsockname()[1] for sock in sockets["fastapi"]}
    http = server(peer, {port: f"https://127.0.0.1:{port}" for port in ports}, received)
    for sock in sockets["express"]:
        sock.close()
    task = asyncio.create_task(http.serve(sockets=sockets["fastapi"]))
    node = await asyncio.create_subprocess_exec(
        "node",
        str(HERE / "express_peer.mjs"),
        str(root / "express"),
        str(pub),
        stdout=asyncio.subprocess.PIPE,
    )
    try:
        if await node.stdout.readline() != b"ready\n":
            raise RuntimeError("Express failed to start")
        async with asyncio.TaskGroup() as group:
            submissions = group.create_task(submit(peer))
            group.create_task(worker(peer, submissions))
            group.create_task(node.wait())
        print((await node.stdout.read()).decode().strip())
        assert node.returncode == 0
        assert (
            received == peer.network.peer(peer.party)["callbackEndpoints"]["on_verify"]
        )
        print("FastAPI received:", *received)
        print(
            "Four signed requests and callbacks passed with both receipts per exchange."
        )
    finally:
        if node.returncode is None:
            node.terminate()
            await node.wait()
        http.should_exit = True
        await task


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        asyncio.run(asyncio.wait_for(trial(Path(tmp), stack), 45))
