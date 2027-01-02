# Open dMRV SDK for Node.js & TypeScript

ES modules, Node 22.12+ (use Node 24 for federation). From the repository root run `npm pack ./sdks/typescript` and install the resulting `.tgz` in your project with `npm install /path/to/open-dmrv-sdk-0.3.0.tgz`. TypeScript consumers should install `@types/node`. The tarball contains the schemas, SQLite bootstrap and declarations.

SDK 0.3.0 keeps the `0.1.0` action media version. The optional `@open-dmrv/sdk/network` export implements `core` and `assurance-v1`. See `v0.3.0/README.md` and `v0.3.0/WORKSPACE.md` in the protocol distribution. Example with operator-provided inputs:

```ts
import { Directory, Store, Exchange, deliver, check } from '@open-dmrv/sdk/network';
const directory = new Directory(check('TrustDirectory', signedDirectory), anchor, partyId, minimumSerial);
const store = new Store(privateDatabasePath, directory);
const exchange = new Exchange(store, signer);
try {
  exchange.enqueue(packet);
  await deliver(exchange, peer => credentialsFor(peer)); // one due item; run a recurring worker
} finally {
  store.close();
}
```

Use an independently pinned authority and a private database per party. Pass only verified transport identities into `handle`. The SDK's `version` export identifies the wire version; `release` from `/network` identifies the network binding.

## Typed submissions and provider responses

Keep the store open and run ingress and the delivery worker independently. Given the validated, ordered records through the developer declaration:

```ts
import { Client, Provider, Exchange, assuranceBundle, reference, type AssuranceRecord } from '@open-dmrv/sdk/network';

async function requestReview(exchange: Exchange, records: AssuranceRecord[], callbackUri?: string) {
  const activity = records[0], claim = records.at(-2);
  if (activity.type !== 'Activity' || !claim || !Array.isArray(claim.type)) throw Error('Check history');
  const job = new Client(exchange).verify({
    provider: 'assurance', activityId: activity.id, transactionId: activity.periodId,
    subjects: activity.scope.subjects, assurance: assuranceBundle(records), callbackUri,
    claim: reference(claim), verificationScope: ['provenance', 'evidenceIntegrity', 'recalculation'],
  });
  const receipt = await job.waitForAcknowledgement({timeoutMs: 30000});
  const result = await job.waitForResult({timeoutMs: 3600000});
  return {id: receipt.messageId, outcome: result.outcome};
}

function answer(exchange: Exchange, assessment: Parameters<Provider['respondToVerification']>[1]) {
  const provider = new Provider(exchange);
  const [request] = provider.pending('verify'); // select the reviewed request in a real service
  if (request) return provider.respondToVerification(request, assessment);
}
```

`Client.register`, `monitor`, `report`, `verify` and `attest` take `Input<V>` for the corresponding verb. Omit `assurance` for core. A `Submission<V>` exposes `id`, `status()` and `result()`; `result()` returns `null` until a callback arrives. A signed service refusal throws `ProtocolError` with its code. Negative business decisions are typed results. `timeoutMs` and `AbortSignal` end only the wait. Resume with `new Submission<'verify'>(exchange, messageId)` using the saved verb and message ID.

Use `Provider.respondToRegistration`, `respondToMonitoring`, `respondToReport`, `respondToVerification`, `respondToAttestation` or `decline`. The SDK supplies issuer, time, ID, signature and assurance binding fields. For assurance configure `new Exchange(store, signer, {resolve, status})` with synchronous lookups for missing entries/revisions and fresh signed status per input record. Fetch ahead of the transaction; perform authorisation and business checks separately.

## Configuring and receiving callbacks

All five typed methods accept `callbackUri`. For example, the requesting party can have this fragment in its **signed directory entry**:

```json
{
  "baseUrl": "https://farm.example",
  "callbackEndpoints": {
    "on_verify": ["https://farm.example/dmrv/v1/on_verify", "https://hooks.example/project-42/on_verify"]
  }
}
```

```ts
const job = new Client(exchange).verify({
  provider: 'assurance', activityId, subjects,
  claim: reference(claim), verificationScope: ['authenticity'],
  callbackUri: 'https://hooks.example/project-42/on_verify',
});
```

An explicit URL must match an authorised entry exactly. Omit it to use the first URL. Without an action list the sole URL is the requester's `baseUrl + '/on_' + action`. Include that URL explicitly if you want to keep it alongside alternatives. The SDK signs `context.callbackUri` and the provider checks it independently. A mismatch throws `CALLBACK_URI_INVALID`. Separate origins require mutual TLS; bearer tokens are never forwarded there.

**Host the listener yourself.** Pass the raw bytes, exact external path, verified `peer` ID and configured listener `origin` to `handle(exchange, input)`. Return its `{status, contentType, body}` unchanged. The origin defaults to your own `baseUrl`. Use the same durable mailbox for ingress and the delivery worker. The provider's `202` acknowledges receipt; `await job.waitForResult()` reads the persisted result after the separate callback POST and does not start a server. The callback receives a signed `200` ACK.

`deliver` handles retries and resolves the original request automatically. With a custom transport use the `endpoint` from `exchange.claim()`, pass the job's `original` to `directory.authenticate` or `httpsCall` for configured callbacks, and supply the actual `receivedUri` to `exchange.receive`. Do not reconstruct a path from the verb.

Run the [FastAPI and Express example](../../examples/callbacks/README.md) from the repository root with `npm ci --prefix examples/callbacks --ignore-scripts` then `pnpm callbacks` after the root install. The protocol ZIP includes `examples/callbacks/express_peer.mjs` and `v0.3.0/README.md` with the full policy.

## Low-level envelopes

```js
import { randomUUID } from 'node:crypto';
import { envelope, keypair, verifyEnvelope, digest } from '@open-dmrv/sdk';

const { privateKey, publicKey } = keypair(); // ephemeral demo only
const identity = { domain: 'network.example', verificationMethod: 'urn:lab:implementer#1' };
const activityId = `urn:uuid:${randomUUID()}`;
const packet = envelope({
  action: 'register', domain: 'agriculture', activityId,
  transactionId: `urn:uuid:${randomUUID()}`, subjects: ['urn:parcel:42'],
  sender: { partyId: 'farm', agentId: 'farm-api', role: 'implement' },
  receiver: { partyId: 'registry', agentId: 'registry-api', role: 'register' },
  callbackUri: 'https://farm.example/on_register'
}, { registrations: [{ kind: 'Activity', object: { id: activityId } }] },
   { ...identity, privateKey });

verifyEnvelope(packet, { ...identity, publicKey }, 'register');
console.log(packet.context.messageId, digest(packet));
```

`validate('Core_register', unknownInput)` returns a typed `Wire['Core_register']` or throws `ProtocolError` with `code` and `pointer`. Use `import type { Wire } from '@open-dmrv/sdk'`. `validateEnvelope` additionally checks action/profile and message binding. `verifyEnvelope` also checks the envelope proof. Call `verify` separately on nested signed records using the corresponding trusted key. `sign`, `canonicalize` (string), `hash` (raw bytes), `digest` (signed JSON fingerprint) and `keypair` are also exported.

`await send(url, packet, receiverTrust, {token, timeoutMs: 15000})` validates the signed ACK and refuses redirects. After authorisation and business checks, use `acknowledge(packet, signer)` and commit it alongside the accepted packet, then `callback(packet, resultFields, signer)` for the separate result. On receipt use `verifyEnvelope` followed by `assertReply(request, reply)`. Persist and resend the original signed packet on network failure.

Pin keys, proof domain, party/agent permissions and URLs out of band. Local HTTP requires `allowLoopback: true` and `127.0.0.1`. See the repository's `examples/interop` for a working caller and `protocol/v0.1.0` for the wire rules. No registry publication or programme approval is implied.
