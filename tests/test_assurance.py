import asyncio
import unittest
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import open_dmrv as sdk
from open_dmrv.assurance import (
    assurance_bundle,
    basis,
    reference,
    revision_history,
    validate_chain,
)
from open_dmrv.client import Client, Provider, Target
from open_dmrv.delivery import Exchange
from open_dmrv.network import Directory
from open_dmrv.state import Store
from test_network import config, fixture


def setup():
    keys, anchor, issue = fixture()
    cfg = deepcopy(config)
    cfg["authorities"] = []
    for party in cfg["participants"]:
        party["profiles"].append("assurance-v1")
        party["bundleModes"] = ["embedded", "hybrid", "referenced"]
    doc = issue(config=cfg)

    def directory(party):
        return Directory(doc, anchor, party, 1)

    a_id = uuid4().urn
    scope = {
        "namespace": "land",
        "subjects": ["alias"],
        "profiles": ["SOC"],
        "start": "2026-01-01",
        "end": "2026-12-31",
    }
    base = {"activityId": a_id, "periodId": uuid4().urn, "issuedAt": sdk._now()}
    a = sdk.sign(
        {
            **base,
            "type": "Activity",
            "name": "Demo",
            "scope": scope,
            "issuer": "implementer",
            "id": a_id,
            "controllers": ["farmer"],
        },
        **keys["implementer"],
    )
    p = sdk.sign(
        {
            **base,
            "id": uuid4().urn,
            "type": "Participation",
            "issuer": "farmer",
            "subject": "alias",
            "activity": reference(a),
            "expiresAt": "2099-01-01T00:00:00.000Z",
        },
        **keys["farmer"],
    )
    return directory, keys, a, p


class Assurance(unittest.TestCase):
    def test_parallel_participation(self):
        directory, keys, a, p = setup()
        d = directory("implementer")
        subjects = ["alpha", "beta"]
        scope = {**a["scope"], "subjects": subjects}
        activity = sdk.sign(
            {**a, "scope": scope, "controllers": ["farmer", "farmer"]},
            **keys["implementer"],
        )
        records = []
        for sub, offset in zip(subjects, (40, -40), strict=True):
            issued = (
                (datetime.now(UTC) + timedelta(seconds=offset))
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z")
            )
            records.append(
                sdk.sign(
                    {
                        **p,
                        "id": uuid4().urn,
                        "subject": sub,
                        "issuedAt": issued,
                        "activity": reference(activity),
                    },
                    **keys["farmer"],
                )
            )
        ctx = d.network.context(
            "registry", "register", a["id"], a["periodId"], subjects
        )
        ctx["profile"] = "assurance-v1"

        def packet():
            return sdk.envelope(
                ctx,
                {
                    "registrations": [
                        {"kind": "Activity", "object": {"id": a["id"], "scope": scope}}
                    ],
                    "assurance": assurance_bundle([activity, *records]),
                },
                keys["implementer"],
            )

        self.assertEqual(len(validate_chain(d, packet())), 3)
        records.reverse()
        self.assertRaises(sdk.ProtocolError, validate_chain, d, packet())

    def test_revision_history(self):
        directory, keys, a, p = setup()
        d = directory("implementer")
        prefix = basis(assurance_bundle([a, p]))
        self.assertEqual(prefix, basis(assurance_bundle([a, p], "referenced")))
        self.assertRaises(
            sdk.ProtocolError, assurance_bundle, [a, p], "embedded", [p["id"]]
        )
        first = sdk.sign(
            {
                "id": uuid4().urn,
                "type": "RegistrationResult",
                "issuer": "registry",
                "activityId": a["id"],
                "objectId": a["id"],
                "issuedAt": sdk._now(),
                "periodId": a["periodId"],
                "basis": prefix,
                "status": "accepted",
            },
            **keys["registry"],
        )
        revision = sdk.sign(
            {
                **first,
                "id": uuid4().urn,
                "revisionOf": first["id"],
                "supersedes": sdk.digest(first),
                "revisionReason": "Correction",
            },
            **keys["registry"],
        )
        self.assertEqual(
            revision_history(d, revision, lambda _: first), [revision, first]
        )
        self.assertRaises(sdk.ProtocolError, revision_history, d, revision)
        self.assertRaises(
            sdk.ProtocolError,
            revision_history,
            d,
            revision,
            lambda _: {**first, "status": "rejected"},
        )
        self.assertRaises(
            sdk.ProtocolError,
            revision_history,
            d,
            sdk.sign({**revision, "periodId": uuid4().urn}, **keys["registry"]),
            lambda _: first,
        )

    def test_client(self):
        directory, keys, a, _ = setup()

        def exchange(party):
            store = Store(":memory:", directory(party))
            self.addCleanup(store.close)
            return Exchange(store, keys[party])

        x, y = exchange("implementer"), exchange("registry")
        target = Target(provider="registry", activity_id=a["id"], subjects=["alias"])
        job = Client(x).register(
            target, registrations=[{"kind": "Activity", "object": {"id": a["id"]}}]
        )
        with self.assertRaises(sdk.ProtocolError):
            asyncio.run(job.wait_for_result(0))
        req = x.claim()
        x.settle(req, 202, y.receive(req["packet"], "implementer"))
        self.assertEqual(
            asyncio.run(job.wait_for_acknowledgement())["messageId"], job.id
        )
        self.assertIsNone(job.result())
        provider = Provider(y)
        key = provider.respond_to_registration(
            provider.pending("register")[0],
            [{"objectId": a["id"], "status": "accepted"}],
        )
        reply = y.claim()
        y.settle(reply, 200, x.receive(reply["packet"], "registry"))
        x.consume(key)
        self.assertEqual(asyncio.run(job.wait_for_result())[0]["status"], "accepted")

    def test_modes(self):
        directory, keys, a, p = setup()
        d = directory("implementer")
        ctx = d.network.context(
            "registry", "register", a["id"], a["periodId"], ["alias"]
        )
        ctx["profile"] = "assurance-v1"
        for mode in ("embedded", "hybrid", "referenced"):
            bundle = assurance_bundle(
                [a, p], mode, [p["id"]] if mode == "hybrid" else []
            )
            packet = sdk.envelope(
                ctx,
                {
                    "registrations": [
                        {
                            "kind": "Activity",
                            "object": {"id": a["id"], "scope": a["scope"]},
                        }
                    ],
                    "assurance": bundle,
                },
                keys["implementer"],
            )
            directory("registry").authenticate(packet)

            def resolve(e):
                return a if e["kind"] == "Activity" else p

            self.assertEqual(validate_chain(d, packet, resolve=resolve), [a, p])
            if mode != "embedded":
                self.assertRaises(sdk.ProtocolError, validate_chain, d, packet)
            self.assertRaises(
                sdk.ProtocolError,
                validate_chain,
                d,
                packet,
                resolve=resolve,
                require_active=True,
            )
            packet["message"]["assurance"]["entries"][1]["reference"]["digest"] = (
                sdk.digest("wrong")
            )
            self.assertRaises(
                sdk.ProtocolError, validate_chain, d, packet, resolve=resolve
            )
