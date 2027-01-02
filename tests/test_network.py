import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import open_dmrv as sdk
from open_dmrv.delivery import Exchange
from open_dmrv.evidence import Vault
from open_dmrv.network import Directory, Network, now
from open_dmrv.reservations import decline, reserve
from open_dmrv.rest import decode, handle
from open_dmrv.state import Store

ROOT = Path(__file__).resolve().parents[1] / "protocol/v0.3.0"
config = json.loads((ROOT / "network.example.json").read_bytes())
activity = uuid4().urn
message = {"registrations": [{"kind": "Activity", "object": {"id": activity}}]}


def fixture():
    root = sdk.keypair()
    domain = config["proofDomain"]
    anchor = {
        "issuer": "authority",
        "domain": domain,
        "business_domain": config["domain"],
        "verification_method": "urn:root:1",
        "public_key": root["public_key"],
    }
    signers, keys = {}, []
    issued = now()
    for member in config["participants"]:
        party = member["partyId"]
        pair = sdk.keypair()
        method = "urn:party:" + party + "#1"
        signers[party] = {
            "private_key": pair["private_key"],
            "domain": domain,
            "verification_method": method,
        }
        keys.append(
            {
                "partyId": party,
                "verificationMethod": method,
                "validFrom": issued - 10000,
                "validUntil": issued + 600000,
                "publicKey": pair["public_key"],
                "mandateId": "urn:mandate:" + party,
                "roles": member["roles"],
            }
        )

    def issue(**changes):
        doc = {
            "type": "TrustDirectory",
            "serial": 1,
            "issuer": anchor["issuer"],
            "issuedAt": issued,
            "expiresAt": issued + 600000,
            "config": config,
            "keys": deepcopy(keys),
        }
        return sdk.sign(
            {**doc, **changes},
            domain=domain,
            verification_method=anchor["verification_method"],
            private_key=root["private_key"],
        )

    return signers, anchor, issue


class NetworkTest(unittest.TestCase):
    def test_ingress(self):
        for raw in (
            b'{"a":1,"a":2}',
            b'{"b":1,"a":2}',
            b"{} ",
            b"\xff",
            b"[" * 50 + b"]" * 50,
        ):
            self.assertRaises(sdk.ProtocolError, decode, raw)
        keys, anchor, issue = fixture()
        doc = issue()
        s = Store(":memory:", Directory(doc, anchor, "registry", 1))
        self.addCleanup(s.close)
        x = Exchange(s, keys["registry"])
        ctx = Network(config, "implementer").context(
            "registry", "register", activity, uuid4().urn, ["parcel"]
        )
        packet = sdk.envelope(ctx, message, keys["implementer"])
        key = packet["context"]["messageId"]

        def post(peer="implementer", header=key, mime=sdk.MEDIA_TYPE):
            return handle(
                x, "POST", "/register", peer, sdk.canonicalize(packet), mime, header
            )[0]

        self.assertEqual(post(peer="second"), 403)
        self.assertEqual(post(header=uuid4().urn), 400)
        self.assertEqual(post(mime="application/json"), 415)
        self.assertFalse(x.inbox())
        self.assertEqual(post(), 202)
        self.assertEqual(post(), 202)
        self.assertEqual(len(x.inbox()), 1)

    def test_delivery(self):
        signers, anchor, issue = fixture()
        doc = issue()

        def exchange(party):
            s = Store(":memory:", Directory(doc, anchor, party, 1))
            self.addCleanup(s.close)
            return Exchange(s, signers[party])

        x, y = exchange("implementer"), exchange("registry")
        ctx = x.store.directory.network.context(
            "registry", "register", activity, uuid4().urn, ["parcel"]
        )
        packet = sdk.envelope(ctx, message, signers["implementer"])
        key = x.enqueue(packet)
        job = x.claim()
        self.assertEqual(x.settle(job, 503), "queued")
        x.store.db.execute("UPDATE dmrv_mail SET due=0")
        again = x.claim()
        self.assertEqual(job["packet"], again["packet"])
        ack = y.receive(packet, "implementer")
        self.assertEqual(ack, y.receive(packet, "implementer"))
        self.assertEqual(x.settle(again, 202, ack), "waiting")
        reply = decline(y.inbox()[0], "Not authorised", signers["registry"])
        y.enqueue(reply)
        self.assertEqual(
            y.settle(y.claim(), 200, x.receive(reply, "registry")), "complete"
        )
        self.assertEqual(x.status(key)["state"], "complete")
        x.consume(reply["context"]["messageId"])
        self.assertFalse(x.inbox())
        self.assertRaises(sdk.ProtocolError, x.replace, key, "registry")
        replacement = x.replace(key, "alternate")
        self.assertNotEqual(replacement, key)
        self.assertRaises(sdk.ProtocolError, x.replace, key, "alternate")
        self.assertEqual(
            x.claim()["packet"]["context"]["receiver"]["partyId"], "alternate"
        )

    def test_concurrent_registries(self):
        keys, anchor, issue = fixture()
        d = Directory(issue(), anchor, "land", 1)
        scope = {
            "namespace": "land",
            "subjects": ["alias"],
            "profiles": ["SOC"],
            "start": "2027-01-01",
            "end": "2027-12-31",
        }
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "land.sqlite"

            def submit(pair):
                registry, developer = pair
                cmd = sdk.sign(
                    {
                        "type": "ReservationRequest",
                        "operation": "reserve",
                        "issuer": registry,
                        "coordinator": "land",
                        "id": uuid4().urn,
                        "scope": scope,
                        "applicationDigest": sdk.digest(developer),
                    },
                    **keys[registry],
                )
                s = Store(path, d)
                try:
                    return reserve(s, cmd, registry, keys["land"])["decision"]
                finally:
                    s.close()

            Store(path, d).close()
            with ThreadPoolExecutor(2) as pool:
                self.assertCountEqual(
                    pool.map(
                        submit, [("registry", "implementer"), ("alternate", "second")]
                    ),
                    ["reserved", "conflict"],
                )

    def test_evidence(self):
        signers, anchor, issue = fixture()
        store = Store(":memory:", Directory(issue(), anchor, "field", 1))
        self.addCleanup(store.close)
        vault = Vault(store, signers["field"])
        asset = {
            "assetId": uuid4().urn,
            "periodId": uuid4().urn,
            "subject": "alias",
            "expectedDigest": sdk.digest("sample"),
        }
        vault.register(dict(**asset, controller="farmer", deleteAfter=now() + 360000))
        scope = dict(
            **asset,
            requester="assurance",
            role="verify",
            purpose="review",
            custodian="field",
        )

        def consent(rev, decision):
            vault.consent(
                sdk.sign(
                    dict(
                        **scope,
                        type="Consent",
                        issuer="farmer",
                        revision=rev,
                        decision=decision,
                        expiresAt=now() + 240000,
                    ),
                    **signers["farmer"],
                ),
                "farmer",
            )

        def request():
            key = uuid4().urn
            return sdk.sign(
                dict(**scope, type="EvidenceRequest", id=key),
                **signers["assurance"],
                purpose="authentication",
                challenge=key,
            )

        self.assertRaises(sdk.ProtocolError, vault.grant, request(), "assurance")
        consent(1, "grant")
        grant = vault.grant(request(), "assurance")
        self.assertRaises(sdk.ProtocolError, vault.redeem, grant, "alternate")
        self.assertEqual(vault.redeem(grant, "assurance"), asset["assetId"])
        self.assertRaises(sdk.ProtocolError, vault.redeem, grant, "assurance")
        checkpoint = store.audit()
        fresh = vault.grant(request(), "assurance")
        consent(2, "withdraw")
        self.assertRaises(sdk.ProtocolError, vault.redeem, fresh, "assurance")
        consent(3, "grant")
        self.assertRaises(sdk.ProtocolError, vault.redeem, fresh, "assurance")
        self.assertGreater(store.audit(checkpoint)["seq"], checkpoint["seq"])
        store.db.execute(
            "UPDATE dmrv_state SET body=json_set(body,'$.deleteAfter',0) WHERE category='asset'"
        )
        self.assertRaises(sdk.ProtocolError, vault.purge, lambda _: False)
        self.assertEqual(vault.purge(lambda key: key == asset["assetId"]), 1)
        self.assertIsNone(store.get("grant-index", grant["id"]))
        self.assertRaises(
            sdk.ProtocolError,
            vault.register,
            dict(**asset, controller="farmer", deleteAfter=now() + 360000),
        )

    def test_directory(self):
        signers, anchor, issue = fixture()
        doc = issue()
        a, b = (
            Directory(doc, anchor, "implementer", 1),
            Directory(doc, anchor, "registry", 1),
        )
        packet = sdk.envelope(
            a.network.context(
                "registry", "register", activity, uuid4().urn, ["parcel"]
            ),
            message,
            signers["implementer"],
        )
        b.authenticate(packet)
        a.discover("registry", b.network.capabilities(signers["registry"]))
        self.assertRaises(sdk.ProtocolError, Directory, doc, anchor, "registry", 2)
        self.assertRaises(
            sdk.ProtocolError, Directory, {**doc, "serial": 4}, anchor, "registry", 1
        )
        a.independent("assurance", ["field", "implementer"])
        self.assertRaises(sdk.ProtocolError, a.independent, "assurance", ["assurance"])
        keys = deepcopy(doc["keys"])
        keys[0]["revokedAt"] = now()
        revoked = Directory(issue(keys=keys, serial=2), anchor, "registry", 1)
        self.assertRaises(sdk.ProtocolError, revoked.authenticate, packet)

    def test_routes(self):
        a, b = Network(config, "implementer"), Network(config, "registry")
        ctx = a.context("registry", "register", activity, uuid4().urn, ["parcel"])
        signer = {
            "private_key": sdk.keypair()["private_key"],
            "verification_method": "urn:key:1",
            "domain": config["proofDomain"],
        }
        packet = sdk.envelope(ctx, message, signer)
        self.assertEqual(b.route(packet), a.route(packet, False))
        self.assertEqual(b.route(packet), "https://registry.example/register")
        self.assertRaises(sdk.ProtocolError, Network(config, "alternate").route, packet)
        packet["context"]["callbackUri"] = "https://second.example/on_register"
        self.assertRaises(sdk.ProtocolError, b.route, packet)
        for origin in [
            "http://dev.example",
            "https://origin.example/a",
            "https://x@foo.example",
            "https://registry.example",
            "https://127.1",
        ]:
            bad = deepcopy(config)
            bad["participants"][0]["baseUrl"] = origin
            self.assertRaises(sdk.ProtocolError, Network, bad, "implementer")
