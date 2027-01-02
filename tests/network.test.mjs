import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { envelope, keypair } from '@open-dmrv/sdk';
import { Network } from '@open-dmrv/sdk/network';
import config from '../protocol/v0.3.0/network.example.json' with { type: 'json' };
import { Directory } from '@open-dmrv/sdk/network';
import { sign } from '@open-dmrv/sdk';
import { fixture } from './network-fixture.mjs';
import { Store, Vault, verifyBytes } from '@open-dmrv/sdk/network';
import { hash } from '@open-dmrv/sdk';
import { assertResult, decline, reserve } from '@open-dmrv/sdk/network';
import { callback, digest } from '@open-dmrv/sdk';
import { Exchange } from '@open-dmrv/sdk/network';
import { decode, handle } from '@open-dmrv/sdk/network';
import { canonicalize, mediaType } from '@open-dmrv/sdk';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const uid = () => `urn:uuid:${randomUUID()}`;
test('Scoped permission, single use, revocation, regrant and audit checkpoint', (t) => {
  const { directory, signers } = fixture(),
    store = new Store(':memory:', directory('field'));
  t.after(() => store.close());
  const vault = new Vault(store, signers.field);
  const data = Buffer.from('synthetic');
  const asset = {
    assetId: uid(),
    periodId: uid(),
    subject: 'alias',
    expectedDigest: 'sha256:' + hash(data).toString('hex'),
  };
  const scope = { ...asset, requester: 'assurance', role: 'verify', purpose: 'review', custodian: 'field' };
  vault.register({ ...asset, controller: 'farmer', deleteAfter: Date.now() + 360000 });
  const consent = (revision, decision) =>
    vault.consent(
      sign(
        { ...scope, type: 'Consent', issuer: 'farmer', revision, decision, expiresAt: Date.now() + 240000 },
        signers.farmer,
      ),
      'farmer',
    );
  const request = (purpose = 'review', id = uid()) =>
    sign(
      { ...scope, type: 'EvidenceRequest', id, purpose },
      { ...signers.assurance, challenge: id, purpose: 'authentication' },
    );
  const req = request();
  assert.throws(() => vault.grant(req, 'assurance'));
  consent(1, 'grant');
  assert.throws(() => vault.grant(request('other'), 'assurance'));
  const token = vault.grant(req, 'assurance');
  assert.deepEqual(vault.grant(req, 'assurance'), token);
  assert.throws(() => vault.redeem(token, 'alternate'));
  assert.equal(vault.redeem(token, 'assurance'), asset.assetId);
  verifyBytes(token, data);
  assert.throws(() => verifyBytes(token, Buffer.alloc(0)));
  assert.throws(() => vault.redeem(token, 'assurance'));
  const cp = store.audit();
  const fresh = vault.grant(request(), 'assurance');
  consent(2, 'withdraw');
  assert.throws(() => vault.redeem(fresh, 'assurance'));
  consent(3, 'grant');
  assert.throws(() => vault.redeem(fresh, 'assurance'));
  assert.ok(store.audit(cp).seq > cp.seq);
  store.db.exec("UPDATE dmrv_state SET body=json_set(body,'$.deleteAfter',0) WHERE category='asset'");
  assert.throws(() => vault.purge(() => false));
  assert.equal(
    vault.purge((id) => id === asset.assetId),
    1,
  );
  assert.equal(store.get('grant-index', token.id), null);
  assert.throws(() => vault.register({ ...asset, controller: 'farmer', deleteAfter: Date.now() + 360000 }));
  store.db.exec('DELETE FROM dmrv_log WHERE seq=2');
  assert.throws(() => store.audit(cp), { code: 'DIGEST_MISMATCH' });
});
const activity = uid();
const input = { registrations: [{ kind: 'Activity', object: { id: activity } }] };
test('REST rejects ambiguous JSON, misbound identities and wrong headers before accepting work', (t) => {
  for (const s of ['{"a":1,"a":2}', '{"b":1,"a":2}', '{} ', '['.repeat(50) + ']'.repeat(50)]) {
    assert.throws(() => decode(Buffer.from(s)), { code: 'SCHEMA_INVALID' });
  }
  const { directory, signers } = fixture(),
    store = new Store(':memory:', directory('registry'));
  t.after(() => store.close());
  const x = new Exchange(store, signers.registry);
  const packet = envelope(
    directory('implementer').network.context('registry', 'register', activity, uid(), ['a']),
    input,
    signers.implementer,
  );
  const post = (opts) =>
    handle(x, {
      method: 'POST',
      path: '/register',
      peer: 'implementer',
      contentType: mediaType,
      body: Buffer.from(canonicalize(packet)),
      idempotencyKey: packet.context.messageId,
      ...opts,
    });
  assert.equal(post({ peer: 'second' }).status, 403);
  assert.equal(post({ idempotencyKey: uid() }).status, 400);
  assert.equal(post({ contentType: 'application/json' }).status, 415);
  assert.equal(x.inbox().length, 0);
  assert.equal(post().status, 202);
  assert.deepEqual(post(), post());
  assert.equal(x.inbox().length, 1);
});
test('Federation validates all five signed request and result pairs with independent role checks', () => {
  const { directory, issue, signers } = fixture();
  const doc = issue({ config: { ...config, authorities: [] } });
  const d = directory('implementer', doc);
  const load = (name) => JSON.parse(readFileSync(`protocol/v0.1.0/examples/${name}.json`));
  for (const [action, party] of Object.entries({
    register: 'registry',
    monitor: 'field',
    report: 'field',
    verify: 'assurance',
    attest: 'authority',
  })) {
    const { context: c, message } = load(action);
    const ctx = d.network.context(party, action, c.activityId, c.transactionId, c.subjects);
    const request = envelope(ctx, message, signers.implementer);
    directory(party, doc).authenticate(request);
    const result = load('on_' + action).message;
    const record =
      result.registrationResults?.[0] ??
      result.evidenceManifest ??
      result.claim ??
      result.verificationResult ??
      result.attestation;
    record.issuer = party;
    record.issuedAt = new Date().toISOString();
    if (action === 'verify') record.independentOf = ['implementer', 'field'];
    if (action === 'monitor')
      Object.assign(record.assets[0], { custodian: 'field', accessService: '/evidence/access-grants' });
    Object.assign(record, sign(record, signers[party]));
    const reply = callback(request, result, signers[party]);
    d.authenticate(reply);
    assertResult(d, request, reply);
    record.id = uid();
    assert.throws(() => assertResult(d, request, callback(request, result, signers[party])), {
      code: 'INVALID_SIGNATURE',
    });
  }
});
test('Two registries, signed refusal, mandatory reservation, owner release and private conflicts', (t) => {
  const { directory, signers } = fixture(),
    land = new Store(':memory:', directory('land'));
  t.after(() => land.close());
  const d = directory('implementer');
  const scope = { namespace: 'land', subjects: ['alias'], profiles: ['SOC'], start: '2027-01-01', end: '2027-12-31' };
  const request = envelope(
    d.network.context('registry', 'register', activity, uid(), scope.subjects),
    { registrations: [{ kind: 'Activity', object: { id: activity, scope } }] },
    signers.implementer,
  );
  const command = (issuer, fields = {}) =>
    sign(
      {
        id: uid(),
        type: 'ReservationRequest',
        coordinator: 'land',
        operation: 'reserve',
        issuer,
        scope,
        applicationDigest: digest(request),
        ...fields,
      },
      signers[issuer],
    );
  const apply = (q) => reserve(land, q, q.issuer, signers.land);
  const q = command('registry'),
    result = apply(q);
  assert.equal(result.decision, 'reserved');
  assert.deepEqual(apply(q), result);
  const response = (extra) =>
    callback(
      request,
      {
        registrationResults: [
          sign(
            {
              type: 'RegistrationResult',
              id: uid(),
              activityId: activity,
              objectId: activity,
              status: 'accepted',
              issuer: 'registry',
              issuedAt: new Date().toISOString(),
              ...extra,
            },
            signers.registry,
          ),
        ],
      },
      signers.registry,
    );
  assertResult(d, request, decline(request, 'Outside mandate', signers.registry));
  assert.throws(() => assertResult(d, request, response({})));
  assertResult(d, request, response({ reservationRequest: q, reservation: result }));
  const conflict = apply(command('alternate', { scope: { ...scope, start: scope.end } }));
  assert.equal(conflict.decision, 'conflict');
  assert.ok(!JSON.stringify(conflict).includes('alias'));
  const release = { operation: 'release', previous: q.id };
  assert.throws(() => apply(command('alternate', release)));
  assert.equal(apply(command('registry', release)).decision, 'released');
  assert.equal(apply(command('alternate')).decision, 'reserved');
});
const signer = { ...keypair(), verificationMethod: 'urn:example:implementer#1', domain: config.proofDomain };
test('Crash recovery, leases, signed ACK replay, early callback, dead letters and directory rollback', (t) => {
  const { directory, issue, signers } = fixture(),
    doc = issue(),
    d = directory('implementer', doc);
  const dir = mkdtempSync(join(tmpdir(), 'network-')),
    path = join(dir, 'messages.db');
  let s = new Store(path, d);
  const peer = new Store(':memory:', directory('registry', doc));
  t.after(() => {
    s.close();
    peer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let x = new Exchange(s, signers.implementer);
  const y = new Exchange(peer, signers.registry);
  const ctx = d.network.context('registry', 'register', activity, uid(), ['parcel']);
  const packet = envelope(ctx, input, signers.implementer),
    id = x.enqueue(packet);
  const job = x.claim();
  assert.equal(x.claim(), null);
  const receipt = y.receive(job.packet, 'implementer');
  s.close();
  s = new Store(path, d);
  x = new Exchange(s, signers.implementer);
  s.db.exec('UPDATE dmrv_mail SET due=0');
  const retry = x.claim();
  assert.deepEqual(retry.packet, packet);
  assert.deepEqual(y.receive(retry.packet, 'implementer'), receipt);
  assert.throws(() => x.settle(job, 202, receipt), { code: 'CONFLICTING_REVISION' });
  assert.throws(() => y.receive(envelope({ ...ctx, messageId: id }, input, signers.implementer), 'implementer'), {
    code: 'CONFLICTING_MESSAGE',
  });
  const rejected = decline(y.inbox()[0], 'Outside mandate', signers.registry);
  y.enqueue(rejected);
  assert.equal(y.inbox().length, 0);
  const response = y.claim();
  assert.equal(y.settle(response, 200, x.receive(rejected, 'registry')), 'complete');
  assert.equal(x.settle(retry, 202, receipt), 'complete');
  x.consume(rejected.context.messageId);
  assert.throws(() => y.enqueue(decline(packet, 'Other reason', signers.registry)), { code: 'UNEXPECTED_CALLBACK' });
  const second = x.enqueue(envelope(ctx, input, signers.implementer));
  assert.equal(x.settle(x.claim(), 503), 'queued');
  assert.equal(x.claim(), null);
  s.db.exec("UPDATE dmrv_mail SET due=0 WHERE state='queued'");
  assert.equal(x.settle(x.claim(), 403), 'dead');
  assert.equal(x.problems()[0].id, second);
  x.retry(second);
  assert.throws(() => x.replace(id, 'registry'));
  assert.notEqual(x.replace(id, 'alternate'), id);
  assert.throws(() => x.replace(id, 'alternate'), { code: 'CONFLICTING_REVISION' });
  const newer = new Store(path, directory('implementer', issue({ serial: 2 })));
  newer.close();
  assert.throws(() => x.claim(), { code: 'CONFLICTING_REVISION' });
});
test('Independent routing, multiple implementors, pinned origin, role and callback', () => {
  const a = new Network(config, 'implementer'),
    b = new Network(config, 'registry');
  const ctx = a.context('registry', 'register', activity, uid(), ['parcel']);
  const packet = envelope(ctx, input, signer);
  assert.equal(a.route(packet, false), 'https://registry.example/register');
  assert.equal(b.route(packet), a.route(packet, false));
  assert.throws(() => new Network(config, 'alternate').route(packet));
  assert.throws(() => b.route(envelope({ ...ctx, callbackUri: 'https://second.example/on_register' }, input, signer)), {
    code: 'CALLBACK_URI_INVALID',
  });
  assert.throws(() => a.context('registry', 'verify', activity, uid(), ['x']));
  assert.equal(
    new Network(config, 'second').context('alternate', 'register', activity, uid(), ['x']).callbackUri,
    'https://second.example/on_register',
  );
  for (const baseUrl of [
    'http://dev.example',
    'https://origin.example/a',
    'https://x@foo.example',
    'https://registry.example',
    'https://127.1',
  ]) {
    const bad = structuredClone(config);
    bad.participants[0].baseUrl = baseUrl;
    assert.throws(() => new Network(bad, 'implementer'));
  }
});
test('Authority signature, delegated role, discovery, expiry, rotation, historical evidence and independence', () => {
  const { directory, anchor, signers, issue, keys } = fixture();
  const a = directory('implementer'),
    b = directory('registry');
  const packet = envelope(
    a.network.context('registry', 'register', activity, uid(), ['parcel']),
    input,
    signers.implementer,
  );
  b.authenticate(packet);
  const caps = b.network.capabilities(signers.registry);
  a.discover('registry', caps);
  assert.throws(() => a.discover('alternate', caps));
  assert.throws(() => new Directory(issue(), anchor, 'registry', 2), { code: 'CONFLICTING_REVISION' });
  assert.throws(() => directory('registry', { ...issue(), serial: 7 }), { code: 'INVALID_SIGNATURE' });
  a.independent('assurance', ['field', 'implementer']);
  assert.throws(() => a.independent('assurance', ['assurance']));
  const old = sign({ issuer: 'registry', value: 1 }, signers.registry);
  const observed = Date.parse(old.proof.created);
  const prev = keys.find((k) => k.partyId === 'registry');
  const replacement = keypair(),
    method = 'urn:party:registry#2';
  const renewed = directory(
    'registry',
    issue({
      serial: 2,
      keys: [
        ...keys.map((k) => (k === prev ? { ...k, revokedAt: observed } : k)),
        { ...prev, delegateId: 'officer', publicKey: replacement.publicKey, verificationMethod: method },
      ],
    }),
  );
  assert.throws(() => renewed.record(old, 'registry', 'register'), { code: 'REVOKED_KEY' });
  const rotated = sign(
    { issuer: 'registry' },
    { ...signers.registry, privateKey: replacement.privateKey, verificationMethod: method },
  );
  renewed.record(rotated, 'registry', 'register');
  assert.throws(() => renewed.record(rotated, 'registry', 'verify'), { code: 'UNAUTHORISED_ROLE' });
  const historical = directory(
    'registry',
    issue({ keys: keys.map((k) => (k === prev ? { ...k, validUntil: observed + 1 } : k)) }),
  );
  historical.record(old, 'registry', 'register', observed);
  assert.throws(() => historical.trust('registry', prev.verificationMethod, 'register', observed + 1), {
    code: 'EXPIRED_KEY',
  });
});
