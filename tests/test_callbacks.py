import json
import unittest
from copy import deepcopy
from pathlib import Path

import open_dmrv as sdk
from open_dmrv.client import Client, Provider, Target
from open_dmrv.delivery import Exchange
from open_dmrv.network import Directory, Network
from open_dmrv.rest import handle, https_call
from open_dmrv.state import Store
from test_network import activity, config, fixture, message

BASE = "https://implementer.example"
HOOKS = "https://hooks.example"
ROUTES = [BASE + "/api/review", HOOKS + "/team/on_register"]


def policy(urls):
    cfg = deepcopy(config)
    cfg["participants"][0]["callbackEndpoints"] = {"on_register": urls}
    return cfg


class Callbacks(unittest.TestCase):
    def test_all_typed_actions(self):
        keys, anchor, issue = fixture()
        cfg = deepcopy(config)
        providers = {
            "register": "registry",
            "monitor": "field",
            "report": "field",
            "verify": "assurance",
            "attest": "authority",
        }
        cfg["participants"][0]["callbackEndpoints"] = {
            f"on_{verb}": [f"{BASE}/on_{verb}", f"{HOOKS}/return/{verb}"]
            for verb in providers
        }
        doc = issue(config=cfg)
        store = Store(":memory:", Directory(doc, anchor, "implementer", 1))
        self.addCleanup(store.close)
        exchange = Exchange(store, keys["implementer"])
        client = Client(exchange)
        examples = Path(__file__).resolve().parents[1] / "protocol/v0.1.0/examples"
        names = {
            "observationRequest": "observation_request",
            "claimTypes": "claim_types",
            "verificationScope": "verification_scope",
            "verificationResult": "verification_result",
        }
        for verb, provider in providers.items():
            with self.subTest(verb=verb):
                example = json.loads((examples / f"{verb}.json").read_bytes())
                ctx = example["context"]
                target = Target(
                    provider=provider,
                    activity_id=ctx["activityId"],
                    subjects=ctx["subjects"],
                )
                url = f"{HOOKS}/return/{verb}"
                kwargs = {names.get(k, k): v for k, v in example["message"].items()}
                getattr(client, verb)(target, callback_uri=url, **kwargs)
                packet = exchange.claim()["packet"]
                self.assertEqual(packet["context"]["callbackUri"], url)
                self.assertEqual(packet["message"], example["message"])
                Directory(doc, anchor, provider, 1).authenticate(packet)
                with self.assertRaises(sdk.ProtocolError) as error:
                    Directory(issue(), anchor, provider, 1).authenticate(packet)
                self.assertEqual(error.exception.code, "CALLBACK_URI_INVALID")

    def test_directory(self):
        for url in (
            "http://x.example/a",
            BASE + "/a?x",
            BASE + "/a#b",
            BASE + "/a/../b",
            BASE + "//x",
            BASE + "/a%2Fb",
            BASE + "/on_report",
            BASE + "/register",
            BASE + "/evidence/read",
            "https://registry.example/a",
            "https://127.1/ok",
        ):
            with self.subTest(url=url), self.assertRaises(sdk.ProtocolError):
                Network(policy([url]), "implementer")
        cfg = policy(ROUTES)
        dev, other = cfg["participants"][:2]
        pin = "sha256:" + "a" * 64
        dev["callbackTlsFingerprints"] = {HOOKS: pin}
        network = Network(cfg, "implementer")
        self.assertEqual(network.endpoint("implementer", "on_register"), ROUTES[0])
        self.assertEqual(
            network.endpoint("implementer", "on_verify"), BASE + "/on_verify"
        )
        self.assertRaises(sdk.ProtocolError, network.certificate_party, pin)
        other["tlsFingerprint"] = pin
        self.assertRaises(sdk.ProtocolError, Network, cfg, "implementer")
        del other["tlsFingerprint"]
        other["callbackEndpoints"] = {"on_register": [HOOKS + "/other"]}
        self.assertRaises(sdk.ProtocolError, Network, cfg, "implementer")
        other["callbackEndpoints"] = {"on_monitor": [other["baseUrl"] + "/on_monitor"]}
        self.assertRaises(sdk.ProtocolError, Network, cfg, "implementer")

    def test_route_binding(self):
        keys, anchor, issue = fixture()
        doc = issue(config=policy(ROUTES))

        def exchange(party):
            store = Store(":memory:", Directory(doc, anchor, party, 1))
            self.addCleanup(store.close)
            return Exchange(store, keys[party])

        x, y = exchange("implementer"), exchange("registry")
        target = Target(provider="registry", activity_id=activity, subjects=["parcel"])

        def send(url):
            return Client(x).register(target, callback_uri=url, **message)

        self.assertRaises(sdk.ProtocolError, send, BASE + "/on_register")
        self.assertIsNone(x.claim())
        job = send(ROUTES[1])
        request = x.claim()
        self.assertEqual(request["packet"]["context"]["callbackUri"], ROUTES[1])
        self.assertNotIn("callbackUri", request["packet"]["message"])
        x.settle(request, 202, y.receive(request["packet"], "implementer"))
        Provider(y).decline(y.inbox()[0], "Outside mandate")
        first = y.claim()
        self.assertEqual(first["endpoint"], ROUTES[1])
        y.settle(first, 503)
        y.store.db.execute("UPDATE dmrv_mail SET due=0 WHERE state='queued'")
        retry = y.claim()
        self.assertEqual(retry["endpoint"], ROUTES[1])
        self.assertEqual(retry["original"], request["packet"])
        self.assertRaises(
            sdk.ProtocolError, y.store.directory.authenticate, retry["packet"], False
        )
        with self.assertRaises(sdk.ProtocolError) as error:
            https_call(
                y.store.directory,
                "implementer",
                "/on_register",
                retry["packet"],
                token="unrelated",
                original=retry["original"],
            )
        self.assertEqual(error.exception.code, "TOKEN_INVALID")

        def post(origin, path):
            return handle(
                x,
                "POST",
                path,
                "registry",
                sdk.canonicalize(retry["packet"]),
                sdk.MEDIA_TYPE,
                retry["id"],
                origin=origin,
            )

        self.assertEqual(post(BASE, "/api/review")[0], 400)
        self.assertIsNone(x.reply(job.id))
        ok = post(HOOKS, "/team/on_register")
        self.assertEqual(ok[0], 200)
        self.assertEqual(ok, post(HOOKS, "/team/on_register"))
        self.assertEqual(post(BASE, "/api/review")[0], 400)
        self.assertEqual(y.settle(retry, 200, json.loads(ok[2])), "complete")
        x.replace(job.id, "alternate")
        self.assertEqual(x.claim()["packet"]["context"]["callbackUri"], ROUTES[1])
        removed = Directory(
            issue(serial=2, config=policy(ROUTES[:1])), anchor, "registry", 2
        )
        with self.assertRaises(sdk.ProtocolError) as error:
            removed.authenticate(retry["packet"], False, retry["original"])
        self.assertEqual(error.exception.code, "CALLBACK_URI_INVALID")
