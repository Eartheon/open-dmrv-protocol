"""Drive the real operator endpoints. Only local operator sessions can issue decisions."""

import json
import tempfile
from contextlib import ExitStack
from http.client import HTTPConnection
from pathlib import Path
from time import monotonic, sleep

from lab import lab
from open_dmrv import digest


def call(ws, op, expected=200, **params):
    url, token = ws.url.split("/#")
    client = HTTPConnection(url.split("//")[1], timeout=30)
    try:
        client.request(
            "POST",
            "/operator",
            json.dumps({"op": op, **params}),
            {"Origin": url, "X-Workspace": token, "Content-Type": "application/json"},
        )
        response = client.getresponse()
        data = json.loads(response.read())
        if response.status != expected:
            raise RuntimeError((ws.party, op, response.status, data))
        return data
    finally:
        client.close()


def wait_for(ws, predicate):
    deadline = monotonic() + 20
    while monotonic() < deadline:
        state = call(ws, "state")
        if predicate(state):
            return state
        sleep(0.1)
    raise TimeoutError((ws.party, [(m["state"], m["error"]) for m in state["mail"]]))


def trial(actors):
    dev, farmer = actors["implementer"], actors["farmer"]
    assert call(dev, "discover", party="assurance")["partyId"] == "assurance"
    project = call(
        dev,
        "create",
        name="Delta trial",
        subjects="alpha,beta",
        controller="farmer",
        start="2026-01-01",
        end="2026-03-31",
    )["id"]
    assert call(
        dev, "dispatch", 400, id=project, action="register", provider="registry"
    )
    call(farmer, "sign", id=project)
    assert len(call(dev, "state")["projects"][0]["records"]) == 3
    for stage, (action, party) in enumerate(
        [
            ("register", "registry"),
            ("monitor", "field"),
            ("report", "reporter"),
            ("verify", "assurance"),
            ("attest", "authority"),
        ]
    ):
        provider = actors[party]
        options = {"id": project, "provider": party, "action": action}
        if action == "verify":
            config = call(dev, "state")["config"]
            implementer = next(
                p for p in config["participants"] if p["partyId"] == "implementer"
            )
            options["callbackUri"] = implementer["callbackEndpoints"]["on_verify"][1]
            assert call(
                dev,
                "dispatch",
                400,
                **options,
                declare="yes",
                claimDigest=digest("different"),
            )
            claim = call(dev, "state")["projects"][0]["records"][-1]
            options.update(declare="yes", claimDigest=digest(claim))
        if action == "register":
            refused = call(
                dev, "dispatch", id=project, action=action, provider="alternate"
            )["id"]
            wait_for(dev, lambda s: s["mail"][-1]["state"] == "waiting")
            call(
                actors["alternate"],
                "decline",
                id=refused,
                reason="Outside service area",
            )
            wait_for(dev, lambda s: s["projects"][0]["state"] == "refused")
            call(dev, "dispatch", 400, id=project, action=action, provider="alternate")
        if action == "monitor":
            provider.close()
        key = call(dev, "dispatch", **options)["id"]
        if action == "monitor":
            wait_for(dev, lambda s: s["mail"][-1]["error"] == "PROCESSING_TIMEOUT")
            dev.close()
            provider.start()
            dev.start()
        state = wait_for(dev, lambda s: s["mail"][-1]["state"] == "waiting")
        assert state["mail"][-1]["receipt"]["receiver"] == party
        if action == "verify":
            assert (
                state["mail"][-1]["packet"]["context"]["callbackUri"]
                == options["callbackUri"]
            )
        assert call(provider, "state")["mail"][-1]["id"] == key
        assert call(provider, "inspect", id=key)["records"] == (3, 4, 5, 7, 8)[stage]
        if action in ("report", "verify"):
            assert (
                call(provider, "approve", 400, id=key)["error"]
                == "ACCESS_SCOPE_INSUFFICIENT"
            )
            call(provider, "ask", id=key)
            choices = [
                d
                for d in call(farmer, "state")["disclosures"]
                if d["request"]["role"] == action
            ]
            assert len(choices) == 2
            for grant in choices:
                call(farmer, "grant", id=grant["id"])
            call(farmer, "revoke", id=choices[0]["id"])
            assert (
                call(provider, "approve", 400, id=key)["error"]
                == "ACCESS_SCOPE_INSUFFICIENT"
            )
            call(farmer, "grant", id=choices[0]["id"])
        callback = call(provider, "approve", id=key, temperature="24.5")["id"]
        state = wait_for(dev, lambda s, n=stage: s["projects"][0]["stage"] == n + 1)
        wait_for(
            provider,
            lambda s, key=callback: any(
                m["id"] == key and m["state"] == "complete" for m in s["mail"]
            ),
        )
        assert call(dev, "inspect", id=callback)["receipt"]
        assert state["mail"][-1]["packet"]["context"]["correlationId"] == key
        call(dev, "consume", id=callback)
        print(
            f"{action} -> on_{action}: verified both receipts ({provider.engine})",
            flush=True,
        )
    records = state["projects"][0]["records"]
    assert (
        state["projects"][0]["state"] == "attested"
        and records[-1]["decision"] == "endorsed_with_qualifications"
    )
    assert records[-3]["report"]["digest"] == digest(records[-4])
    assert len(records) == 9 and records[-4]["statement"]["object"]["observations"] == 6
    other = call(
        dev,
        "create",
        name="Withdrawal",
        subjects="gamma",
        controller="farmer",
        start="2026-01-01",
        end="2026-03-31",
    )["id"]
    call(farmer, "sign", id=other)
    pending = call(dev, "dispatch", id=other, provider="registry", action="register")[
        "id"
    ]
    wait_for(dev, lambda s: s["mail"][-1]["state"] == "waiting")
    call(farmer, "withdraw", id=other)
    assert (
        call(actors["registry"], "approve", 400, id=pending)["error"]
        == "RESOURCE_WITHDRAWN"
    )
    assert len(call(actors["land"], "state")["holds"]) == 2
    call(actors["registry"], "decline", id=pending, reason="Participation withdrawn")
    wait_for(
        dev,
        lambda s: s["mail"][-1]["packet"]["context"].get("correlationId") == pending,
    )
    for ws in actors.values():
        assert call(ws, "audit")["seq"] > 0
    print(
        "Full assurance trial passed: participation, evidence grants, declaration, independent review and attestation."
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp, ExitStack() as stack:
        trial(lab(Path(temp), stack))
