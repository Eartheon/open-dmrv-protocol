// Run with `pnpm interop`. This one-shot lab uses ephemeral keys and memory only.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { acknowledge, assertReply, envelope, keypair, mediaType, send, verify, verifyEnvelope } from '@open-dmrv/sdk';

const uuid = () => `urn:uuid:${randomUUID()}`;
const { privateKey, publicKey } = keypair();
const identity = { domain: 'lab.example', verificationMethod: 'urn:lab:implementer#1' };
const signer = { ...identity, privateKey };
const activityId = uuid();
const request = envelope(
  {
    domain: 'agriculture',
    action: 'register',
    activityId,
    transactionId: uuid(),
    subjects: ['urn:lab:parcel:42'],
    sender: { partyId: 'implementer', agentId: 'node', role: 'implement' },
    receiver: { partyId: 'registry', agentId: 'python', role: 'register' },
    callbackUri: 'https://implementer.example/on_register',
  },
  { registrations: [{ kind: 'Activity', object: { id: activityId, name: 'Kāveri · 水田' } }] },
  signer,
);

let registry, result;
const listener = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/on_register');
    assert.equal(req.headers['content-type'], mediaType);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const packet = verifyEnvelope(JSON.parse(Buffer.concat(chunks)), registry, 'on_register');
    assert.equal(req.headers['idempotency-key'], packet.context.messageId);
    assertReply(request, packet);
    const [record] = packet.message.registrationResults;
    assert.ok(verify(record, registry));
    assert.equal(record.activityId, activityId);
    assert.equal(record.objectId, activityId);
    assert.equal(record.issuer, 'registry');
    result = record.status;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(acknowledge(packet, signer)));
  } catch (e) {
    console.error(e.message);
    res.writeHead(400).end();
  }
});
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const child = spawn('uv', ['run', '--locked', '--project', 'sdks/python', 'python', 'examples/interop/registry.py'], {
  stdio: ['pipe', 'pipe', 'inherit'],
  timeout: 30000,
});
const exit = once(child, 'close');
try {
  // Bootstrap with an out-of-band channel. The declared HTTPS address is
  // mapped to a fixed loopback listener for this local transport exercise.
  child.stdin.end(JSON.stringify({ ...identity, publicKey, port: listener.address().port }));
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, 'line'),
    exit.then(() => {
      throw Error('Registry did not start');
    }),
  ]);
  const { port, publicKey: peer } = JSON.parse(line);
  registry = { publicKey: peer, domain: identity.domain, verificationMethod: 'urn:lab:registry#1' };
  await send(`http://127.0.0.1:${port}/register`, request, registry, { allowLoopback: true });
  console.log('Node → Python: register accepted, signed 202 ACK verified.');
  assert.equal((await exit)[0], 0);
  assert.equal(result, 'accepted');
  console.log('Python → Node: on_register and result verified, signed 200 ACK verified.');
} finally {
  if (child.exitCode === null) child.kill();
  listener.close();
}
