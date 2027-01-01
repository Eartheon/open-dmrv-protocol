# Open dMRV SDK for Node.js & TypeScript

ES modules, Node 22.12+ (Node 24 recommended). From the repository root run `npm pack ./sdks/typescript` and install the resulting `.tgz` in your project with `npm install /path/to/open-dmrv-sdk-0.1.0.tgz`. TypeScript consumers should install `@types/node`. The tarball contains the schema and declarations.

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
