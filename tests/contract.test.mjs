import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  actions,
  assertReply,
  callback,
  canonicalize,
  digest,
  hash,
  keypair,
  mediaType,
  send,
  validate,
  validateEnvelope,
  verify,
  verifyEnvelope,
  version,
} from '@open-dmrv/sdk';
import { verbs, errors } from '../protocol/v0.1.0/contract.mjs';

const dir = `protocol/v${version}/examples`;
const load = (name) => JSON.parse(readFileSync(`${dir}/${name}.json`));
const trust = load('trust'),
  receipts = load('receipts');
const ref = (record) => ({ id: record.id, digest: digest(record) });

test('exactly five request/callback pairs; the published OpenAPI binding agrees with the SDK', () => {
  assert.deepEqual(verbs, ['register', 'monitor', 'report', 'verify', 'attest']);
  assert.deepEqual(
    actions,
    verbs.flatMap((a) => [a, 'on_' + a]),
  );
  const api = JSON.parse(readFileSync(`${dir}/../openapi.json`));
  assert.equal(api.info.version, version);
  for (const name of actions) {
    const { post } = api.paths['/' + name];
    assert.equal(post.requestBody.content[mediaType].schema.$ref, `#/components/schemas/${name}`);
    assert.ok(post.responses[name.startsWith('on_') ? 200 : 202]);
  }
  for (const code of Object.keys(errors))
    validate('Nack', { ack: { status: 'NACK' }, error: { code, message: 'Test' } });
});
for (const verb of verbs)
  test(`${verb}: verify both envelopes, independently signed output and receipts`, () => {
    const req = verifyEnvelope(load(verb), trust.implement, verb);
    const res = verifyEnvelope(load('on_' + verb), trust[verb], 'on_' + verb);
    assertReply(req, res);
    const record = Object.values(res.message)
      .flat()
      .find((v) => v.proof);
    assert.ok(verify(record, trust[verb]));
    assert.equal(record.issuer, req.context.receiver.partyId);
    assert.equal(record.activityId, req.context.activityId);
    for (const packet of [req, res]) {
      validate('Envelope', packet);
      const c = packet.context,
        ack = validate('Ack', receipts[c.action]);
      assert.ok(verify(ack, trust[c.receiver.role]));
      assert.equal(ack.messageId, c.messageId);
      assert.equal(ack.digest, digest(packet));
      assert.equal(ack.receiver, c.receiver.partyId);
    }
  });
test('follow all references back to the exact bytes and validate the ancillary resources', () => {
  const reg = load('on_register').message.registrationResults[0];
  const manifest = load('on_monitor').message.evidenceManifest;
  const claim = load('on_report').message.claim;
  const review = load('on_verify').message.verificationResult;
  const att = load('on_attest').message.attestation;
  assert.deepEqual(load('monitor').message.registration, ref(reg));
  assert.deepEqual(manifest.registration, ref(reg));
  assert.deepEqual(load('report').message.evidence, [ref(manifest)]);
  assert.deepEqual(claim.evidence, [ref(manifest)]);
  assert.deepEqual(load('verify').message.claim, ref(claim));
  assert.deepEqual(review.claim, ref(claim));
  assert.deepEqual(load('attest').message, { claim: ref(claim), verificationResult: ref(review) });
  assert.deepEqual(att.claim, ref(claim));
  assert.deepEqual(att.verificationResult, ref(review));
  const status = validate('Status', load('status'));
  assert.equal(status.objectId, att.id);
  assert.ok(verify(status, trust.attest));
  assert.ok(verify(validate('Capabilities', load('capabilities')), trust.monitor));
  const request = validate('AccessRequest', load('access-request'));
  assert.ok(verify(request, { ...trust.verify, purpose: 'authentication', challenge: request.id }));
  const grant = validate('AccessGrant', load('access-grant'));
  assert.ok(verify(grant, { ...trust.monitor, purpose: 'capabilityDelegation' }));
  const csv = readFileSync(`${dir}/reading.csv`);
  assert.equal(manifest.assets[0].sizeBytes, csv.length);
  assert.equal(manifest.assets[0].digest, 'sha256:' + hash(csv).toString('hex'));
  assert.equal(grant.expectedDigest, manifest.assets[0].digest);
  assert.equal(errors[validate('Nack', load('nack')).error.code], 400);
});
test('closed envelopes, profiles, challenge, correlation and trusted proof settings', () => {
  const req = load('verify'),
    reply = load('on_verify');
  for (const [key, value] of Object.entries({
    version: '0.0.1',
    profile: 'other',
    callbackUri: 'http://untrusted.example',
    unexpected: true,
    subjects: [],
  })) {
    assert.throws(() => validateEnvelope({ ...req, context: { ...req.context, [key]: value } }));
  }
  assert.throws(() => validateEnvelope(req, 'attest'), { code: 'INVALID_CONTEXT' });
  assert.throws(() => validateEnvelope({ ...req, proof: { ...req.proof, challenge: reply.context.messageId } }), {
    code: 'INVALID_CONTEXT',
  });
  for (const patch of [
    { domain: 'other' },
    { publicKey: trust.monitor.publicKey },
    { verificationMethod: 'urn:wrong' },
  ]) {
    assert.throws(() => verifyEnvelope(req, { ...trust.implement, ...patch }), { code: 'INVALID_SIGNATURE' });
  }
  const changed = structuredClone(req);
  changed.message.verificationScope.push('other');
  assert.throws(() => verifyEnvelope(changed, trust.implement), { code: 'INVALID_SIGNATURE' });
  for (const patch of [
    { domain: 'other' },
    { subjects: ['other'] },
    { sender: req.context.sender },
    { correlationId: req.context.transactionId },
  ]) {
    assert.throws(() => assertReply(req, { ...reply, context: { ...reply.context, ...patch } }), {
      code: 'UNEXPECTED_CALLBACK',
    });
  }
  assert.throws(() => canonicalize({ value: Number.NaN }));
  assert.throws(() => canonicalize('\ud800'));
  assert.throws(() => validate('Claim', { ...load('on_report').message.claim, revisionOf: 'urn:old' }));
});
test('asynchronous failure is a signed callback with no result', () => {
  const { privateKey, publicKey } = keypair();
  const identity = { domain: 'network.example', verificationMethod: 'urn:provider:1' };
  const reply = callback(
    load('verify'),
    { status: 'failed', error: { code: 'EVIDENCE_UNAVAILABLE', message: 'Custodian offline' } },
    { privateKey, ...identity },
  );
  verifyEnvelope(reply, { publicKey, ...identity }, 'on_verify');
  reply.message.verificationResult = load('on_verify').message.verificationResult;
  assert.throws(() => validateEnvelope(reply), { code: 'SCHEMA_INVALID' });
});
test('HTTP sender checks status, ACK digest, peer and errors; loopback requires opt-in', async (t) => {
  const req = load('verify');
  let status = 202,
    body = receipts.verify;
  const server = createServer((incoming, res) => {
    incoming.resume();
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/verify`;
  const post = () => send(url, req, trust.verify, { allowLoopback: true });
  await assert.rejects(send(url, req, trust.verify), TypeError);
  assert.deepEqual(await post(), body);
  status = 200;
  await assert.rejects(post(), { code: 'INVALID_SIGNATURE' });
  status = 202;
  body = receipts.monitor;
  await assert.rejects(post(), { code: 'INVALID_SIGNATURE' });
  status = 400;
  body = load('nack');
  await assert.rejects(post(), { code: 'SCHEMA_INVALID', pointer: '/context/receiver' });
  status = 202;
  body = 'x'.repeat(65537);
  await assert.rejects(post(), { code: 'PAYLOAD_TOO_LARGE' });
});
