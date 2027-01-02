"""Cross-check the published Node fixtures with an independent Python stack."""

import json
import unittest
from pathlib import Path

import open_dmrv as dmrv
from jsonschema import Draft202012Validator
from openapi_spec_validator import validate as validate_openapi

ROOT = Path(__file__).resolve().parents[1] / "protocol" / f"v{dmrv.VERSION}"


def load(name):
    return json.loads((ROOT / "examples" / (name + ".json")).read_bytes())


def trust(role):
    item = load("trust")[role]
    return {
        "public_key": item["publicKey"],
        "verification_method": item["verificationMethod"],
        "domain": item["domain"],
    }


class Contract(unittest.TestCase):
    def test_network_contract(self):
        network=ROOT.parent/"v0.3.0"
        Draft202012Validator.check_schema(json.loads((network/"schema.json").read_bytes()))
        validate_openapi(json.loads((network/"openapi.json").read_bytes()))

    def test_published_contract(self):
        Draft202012Validator.check_schema(
            json.loads((ROOT / "schema.json").read_bytes())
        )
        validate_openapi(json.loads((ROOT / "openapi.json").read_bytes()))

    def test_registration_profile(self):
        profile = ROOT.parent / "profiles" / "oncm-registration"
        Draft202012Validator.check_schema(json.loads((profile / "schema.json").read_bytes()))
        validate_openapi(json.loads((profile / "openapi.json").read_bytes()))
        callback = load("on_register")
        callback["context"].update(profile="oncm-registration", domain="carbon:pilot")
        with self.assertRaises(dmrv.ProtocolError) as exc:
            dmrv.validate_envelope(callback)
        self.assertEqual(exc.exception.code, "SCHEMA_INVALID")
        failure = load("on_register")
        failure["context"] = callback["context"]
        failure["message"] = {
            "status": "failed",
            "completedAt": callback["message"]["completedAt"],
            "error": {"code": "ACCESS_DENIED", "message": "Access denied"},
        }
        dmrv.validate_envelope(failure)

    def test_signed_transcript(self):
        receipts = load("receipts")
        self.assertEqual(len(dmrv.ACTIONS), 10)
        for action in dmrv.ACTIONS:
            with self.subTest(action=action):
                callback = action.startswith("on_")
                role = action[3:] if callback else "implement"
                packet = dmrv.verify_envelope(load(action), trust(role), action)
                if callback:
                    dmrv.assert_reply(load(role), packet)
                    data = packet["message"]
                    result = next(
                        v for k, v in data.items() if k not in {"status", "completedAt"}
                    )
                    self.assertTrue(
                        dmrv.verify(
                            result[0] if isinstance(result, list) else result,
                            **trust(role),
                        )
                    )
                ack = dmrv.validate("Ack", receipts[action])
                self.assertEqual(ack["digest"], dmrv.digest(packet))
                self.assertTrue(
                    dmrv.verify(ack, **trust("implement" if callback else action))
                )

    def test_invalid_packets(self):
        req = load("register")
        req["context"]["subjects"].append("extra")
        with self.assertRaises(dmrv.ProtocolError) as exc:
            dmrv.verify_envelope(req, trust("implement"))
        self.assertEqual(exc.exception.code, "INVALID_SIGNATURE")
        req["context"]["timestamp"] = "yesterday"
        with self.assertRaises(dmrv.ProtocolError) as exc:
            dmrv.validate_envelope(req)
        self.assertEqual(exc.exception.code, "SCHEMA_INVALID")
        reply = load("on_register")
        reply["context"]["correlationId"] = reply["context"]["transactionId"]
        with self.assertRaises(dmrv.ProtocolError):
            dmrv.assert_reply(load("register"), reply)
        with self.assertRaises(ValueError):
            dmrv.send("http://127.0.0.1/register", load("register"), trust("register"))

    def test_signed_failure(self):
        keys = dmrv.keypair()
        options = {"domain": "network.example", "verification_method": "urn:provider:key"}
        request = load("verify")
        reply = dmrv.callback(
            request,
            {"status": "failed", "error": load("nack")["error"]},
            dict(private_key=keys["private_key"], **options),
        )
        dmrv.verify_envelope(reply, dict(public_key=keys["public_key"], **options))
        self.assertNotIn("verificationResult", reply["message"])
