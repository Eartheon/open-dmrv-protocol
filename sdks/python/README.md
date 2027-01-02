# Open dMRV Python SDK

Python 3.11+. Install with `python -m pip install ./sdks/python` from the repository root, or install the `.whl` from `pnpm package`. The wheel includes the JSON Schema.

SDK 0.3.0 retains the `0.1.0` action media version. Use SQLite 3.38+ with JSON support for the optional `core` federation binding. See `v0.3.0/README.md` and `v0.3.0/LAN.md` in the protocol distribution. Example with operator-provided inputs:

```python
from open_dmrv.network import Directory
from open_dmrv.state import Store
from open_dmrv.delivery import Exchange
from open_dmrv.rest import deliver

directory = Directory(signed_directory, anchor, party_id, minimum_serial)
store = Store(private_database_path, directory)
try:
    exchange = Exchange(store, signer)
    exchange.enqueue(packet)
    deliver(exchange, credentials_for)  # one due item; run a recurring worker
finally:
    store.close()
```

Use an independently pinned anchor with `issuer`, `verification_method`, `public_key`, `domain`, `business_domain`. `credentials_for(party_id)` returns paths `ca`, `cert` and `key` for mutual TLS. Give `rest.handle` only verified transport identities. `network.RELEASE` identifies the network binding; `open_dmrv.VERSION` identifies the wire version.

```python
from uuid import uuid4
import open_dmrv as sdk

keys = sdk.keypair()  # ephemeral demo only
identity = dict(domain="network.example", verification_method="urn:lab:implementer#1")
activity = uuid4().urn
packet = sdk.envelope({
    "action": "register", "domain": "agriculture", "activityId": activity,
    "transactionId": uuid4().urn, "subjects": ["urn:parcel:42"],
    "sender": {"partyId": "farm", "agentId": "farm-api", "role": "implement"},
    "receiver": {"partyId": "registry", "agentId": "registry-api", "role": "register"},
    "callbackUri": "https://farm.example/on_register"
}, {"registrations": [{"kind": "Activity", "object": {"id": activity}}]},
   dict(private_key=keys["private_key"], **identity))

sdk.verify_envelope(packet, dict(public_key=keys["public_key"], **identity), "register")
print(packet["context"]["messageId"], sdk.digest(packet))
```

`validate("Core_register", data)` checks the schema; `validate_envelope` adds message binding and `verify_envelope` also checks the signature. `ProtocolError` exposes `code` and `pointer`. Check nested objects individually with `verify`. `canonicalize` returns UTF-8 bytes. `sign` and `verify` take keyword arguments, while `envelope`, `acknowledge`, `callback`, `verify_envelope` and `send` accept signer or trust dictionaries as shown.

`send(url, packet, receiver_trust, token=token, timeout=15)` accepts a pinned receiver and validates the signed ACK. Redirects are refused. After authorisation, persist the packet and `acknowledge(packet, signer)` together, then use `callback(packet, result_fields, signer)` for the separate result. Verify it and use `assert_reply(request, reply)` to check correlation. Retry with the original signed packet.

Use trusted configuration for keys, proof domain, URLs and permission checks. Local HTTP requires `allow_loopback=True` and `127.0.0.1`. See `examples/interop/registry.py` in the repository for a working registrar and `protocol/v0.1.0` for the wire rules.
