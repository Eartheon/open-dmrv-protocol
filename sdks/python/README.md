# Open dMRV Python SDK

Python 3.11+. Install with `python -m pip install ./sdks/python` from the repository root, or install the `.whl` from `pnpm package`. The wheel includes the JSON Schema.

SDK 0.3.0 retains the `0.1.0` action media version. Use SQLite 3.38+ with JSON support for the optional `core` and `assurance-v1` federation profiles. See `v0.3.0/README.md` and `v0.3.0/WORKSPACE.md` in the protocol distribution. Example with operator-provided inputs:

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

## Typed submissions and provider responses

Keep the store open and run the HTTPS ingress and outbox worker independently. Given the validated, ordered records through the developer declaration:

```python
from open_dmrv.assurance import assurance_bundle, reference
from open_dmrv.client import Client, Provider, Target

async def request_review(exchange, records, callback_uri: str | None = None):
    activity, claim = records[0], records[-2]
    target = Target(provider="assurance", activity_id=activity["id"],
                    transaction_id=activity["periodId"], subjects=activity["scope"]["subjects"],
                    assurance=assurance_bundle(records))
    job = Client(exchange).verify(target, claim=reference(claim),
                                  callback_uri=callback_uri,
                                  verification_scope=["provenance", "evidenceIntegrity", "recalculation"])
    receipt = await job.wait_for_acknowledgement(timeout=30)
    result = await job.wait_for_result(timeout=3600)
    return receipt["messageId"], result["outcome"]

def answer(local_exchange, assessment):
    provider = Provider(local_exchange)
    request = provider.pending("verify")[0]  # select the reviewed request in a real service
    return provider.respond_to_verification(request, assessment)
```

`Client.register`, `monitor`, `report`, `verify` and `attest` take a `Target` plus action-specific keyword arguments. Omit `assurance` for core. The returned `Submission` exposes `id`, `status()` and `result()`; the result is `None` until a callback arrives. A signed service refusal raises `ProtocolError` with its code. A negative business decision is a typed result. A timeout or asyncio cancellation ends only the wait. Save the message ID and resume with `Submission(exchange, message_id)`.

Use `Provider.respond_to_registration`, `respond_to_monitoring`, `respond_to_report`, `respond_to_verification`, `respond_to_attestation` or `decline`. The SDK supplies issuer, time, ID, signature and assurance binding fields. For assurance, configure `Exchange(store, signer, resolve=record_lookup, status=current_status)` with synchronous lookups for missing entries/revisions and fresh signed status per input record. Fetch ahead of the transaction; verify permissions and perform business checks separately. The installed package includes `py.typed`.

## Configuring and receiving callbacks

All five typed methods accept the keyword `callback_uri`. For example, the requesting party can have this fragment in its **signed directory entry**:

```json
{
  "baseUrl": "https://farm.example",
  "callbackEndpoints": {
    "on_verify": ["https://farm.example/dmrv/v1/on_verify", "https://hooks.example/project-42/on_verify"]
  }
}
```

```python
job = Client(exchange).verify(
    target, claim=reference(claim), verification_scope=["authenticity"],
    callback_uri="https://hooks.example/project-42/on_verify",
)
```

An explicit URL must match an authorised entry exactly. Omit it or pass `None` to use the first URL. Without an action list the sole URL is the requester's `baseUrl + "/on_" + action`. Include that URL explicitly if you want to keep it alongside alternatives. The SDK signs `context.callbackUri` and the provider checks it independently. A mismatch raises `CALLBACK_URI_INVALID`. Separate origins require mutual TLS; bearer tokens are never forwarded there.

**Host the listener yourself.** Forward the original request bytes, exact external path, verified peer ID and configured listener origin to `open_dmrv.rest.handle`. Return its `(status, content_type, body)` unchanged. The origin defaults to your own `baseUrl`. Use the same durable mailbox for ingress and the delivery worker. The provider's `202` acknowledges receipt; `await job.wait_for_result()` reads the persisted result after the separate callback POST and does not start a server. The callback receives a signed `200` ACK.

`deliver` handles retries and resolves the original request automatically. With a custom transport use `exchange.claim()["endpoint"]` on a claimed job, pass its `original` to `directory.authenticate` or `https_call` for configured callbacks, and supply the actual `received_uri` to `exchange.receive`. Do not reconstruct a path from the verb.

Run the [FastAPI and Express example](../../examples/callbacks/README.md) from the repository root with `npm ci --prefix examples/callbacks --ignore-scripts` then `pnpm callbacks` after the root install. The protocol ZIP includes `examples/callbacks/fastapi_peer.py` and `v0.3.0/README.md` with the full policy.

## Low-level envelopes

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
