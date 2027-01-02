import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sign, envelope, digest } from '@open-dmrv/sdk';
import { reference, assuranceBundle, validateChain, Exchange, Store } from '@open-dmrv/sdk/network';
import { fixture } from './network-fixture.mjs';
import config from '../protocol/v0.3.0/network.example.json' with { type: 'json' };
import { Client, Provider, basis, revisionHistory } from '@open-dmrv/sdk/network';
const uid = () => `urn:uuid:${randomUUID()}`;
test('Signed revisions preserve scope, bind exact previous bytes and require a complete history', () => {
  const { d, a, p, signers } = setup();
  const bundle = assuranceBundle([a, p]);
  assert.equal(basis(bundle), basis(assuranceBundle([a, p], 'referenced')));
  assert.throws(() => assuranceBundle([a, p], 'embedded', [p.id]), { code: 'SCHEMA_INVALID' });
  const first = sign(
    {
      issuer: 'registry',
      type: 'RegistrationResult',
      id: uid(),
      objectId: a.id,
      activityId: a.id,
      periodId: a.periodId,
      issuedAt: new Date().toISOString(),
      basis: basis(bundle),
      status: 'accepted',
    },
    signers.registry,
  );
  const revision = sign(
    { ...first, id: uid(), revisionOf: first.id, revisionReason: 'Correction', supersedes: digest(first) },
    signers.registry,
  );
  assert.deepEqual(
    revisionHistory(d, revision, () => first),
    [revision, first],
  );
  assert.throws(() => revisionHistory(d, revision), { code: 'OBJECT_NOT_FOUND' });
  assert.throws(() => revisionHistory(d, revision, () => ({ ...first, status: 'rejected' })), {
    code: 'DIGEST_MISMATCH',
  });
  assert.throws(() => revisionHistory(d, sign({ ...revision, periodId: uid() }, signers.registry), () => first), {
    code: 'INVALID_CONTEXT',
  });
});
test('A signed result with an unrelated basis cannot advance a monitoring request', () => {
  const { a, p, d, signers } = setup();
  const issue = (value) =>
    sign(
      {
        issuer: 'registry',
        type: 'RegistrationResult',
        id: uid(),
        objectId: a.id,
        activityId: a.id,
        periodId: a.periodId,
        issuedAt: new Date().toISOString(),
        basis: value,
        status: 'accepted',
      },
      signers.registry,
    );
  const packet = (r) =>
    envelope(
      { ...d.network.context('field', 'monitor', a.id, a.periodId, a.scope.subjects), profile: 'assurance-v1' },
      {
        registration: reference(r),
        observationRequest: {
          spatial: {},
          temporal: { start: a.scope.start, end: a.scope.end },
          phenomena: ['temperature'],
        },
        assurance: assuranceBundle([a, p, r]),
      },
      signers.implementer,
    );
  assert.equal(validateChain(d, packet(issue(basis(assuranceBundle([a, p]))))).length, 3);
  assert.throws(() => validateChain(d, packet(issue(digest('unrelated')))), { code: 'DIGEST_MISMATCH' });
});
test('Typed registration separates delivery from decision and retains the result after consumption', async (t) => {
  const { dir, signers, a } = setup();
  const open = (id) => {
    const s = new Store(':memory:', dir(id));
    t.after(() => s.close());
    return new Exchange(s, signers[id]);
  };
  const x = open('implementer'),
    y = open('registry');
  const job = new Client(x).register({
    provider: 'registry',
    activityId: a.id,
    subjects: ['alias'],
    registrations: [{ kind: 'Activity', object: { id: a.id } }],
  });
  await assert.rejects(job.waitForAcknowledgement({ timeoutMs: 0 }), { code: 'PROCESSING_TIMEOUT' });
  const req = x.claim();
  x.settle(req, 202, y.receive(req.packet, 'implementer'));
  assert.equal((await job.waitForAcknowledgement()).messageId, job.id);
  assert.equal(job.result(), null);
  const provider = new Provider(y);
  const id = provider.respondToRegistration(provider.pending('register')[0], [{ objectId: a.id, status: 'accepted' }]);
  const answer = y.claim();
  y.settle(answer, 200, x.receive(answer.packet, 'registry'));
  x.consume(id);
  assert.equal((await job.waitForResult())[0].status, 'accepted');
});
export function setup() {
  const f = fixture(),
    network = structuredClone(config),
    modes = ['embedded', 'hybrid', 'referenced'];
  network.authorities = [];
  for (const party of network.participants) {
    party.profiles.push('assurance-v1');
    party.bundleModes = modes;
  }
  const doc = f.issue({ config: network });
  const dir = (id) => f.directory(id, doc);
  const d = dir('implementer');
  const scope = { namespace: 'land', profiles: ['SOC'], subjects: ['alias'], start: '2026-01-01', end: '2026-12-31' };
  const base = { issuedAt: new Date().toISOString(), activityId: uid(), periodId: uid() };
  const a = sign(
    {
      ...base,
      id: base.activityId,
      name: 'Demo',
      type: 'Activity',
      scope,
      controllers: ['farmer'],
      issuer: 'implementer',
    },
    f.signers.implementer,
  );
  const p = sign(
    {
      ...base,
      id: uid(),
      issuer: 'farmer',
      type: 'Participation',
      activity: reference(a),
      subject: 'alias',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
    f.signers.farmer,
  );
  const ctx = {
    ...d.network.context('registry', 'register', a.id, a.periodId, scope.subjects),
    profile: 'assurance-v1',
  };
  const message = { registrations: [{ kind: 'Activity', object: { id: a.id, scope } }] };
  return { dir, d, a, p, ctx, message, modes, signers: f.signers };
}
test('Participation follows parcel order even when signatures arrive in reverse order', () => {
  const { d, a, p, ctx, signers } = setup();
  const subjects = ['alpha', 'beta'],
    scope = { ...a.scope, subjects };
  const activity = sign({ ...a, scope, controllers: ['farmer', 'farmer'] }, signers.implementer);
  const records = subjects.map((subject, i) =>
    sign(
      {
        ...p,
        id: uid(),
        subject,
        activity: reference(activity),
        issuedAt: new Date(Date.now() + (i ? -40000 : 40000)).toISOString(),
      },
      signers.farmer,
    ),
  );
  const packet = () =>
    envelope(
      { ...ctx, subjects },
      {
        registrations: [{ kind: 'Activity', object: { id: activity.id, scope } }],
        assurance: assuranceBundle([activity, ...records]),
      },
      signers.implementer,
    );
  assert.equal(validateChain(d, packet()).length, 3);
  records.reverse();
  assert.throws(() => validateChain(d, packet()), { code: 'INVALID_CONTEXT' });
});
test('All three histories require exact activity and signed permission; status and resolution fail closed', (t) => {
  const { d, a, p, ctx, message, modes, signers } = setup();
  const resolve = (e) => [a, p].find((r) => r.id === e.reference.id);
  const store = new Store(':memory:', d);
  t.after(() => store.close());
  for (const mode of modes) {
    const assurance = assuranceBundle([a, p], mode, mode === 'hybrid' ? [p.id] : []);
    const packet = envelope(ctx, { ...message, assurance }, signers.implementer);
    const x = new Exchange(store, signers.implementer, { resolve });
    x.enqueue(packet);
    assert.deepEqual(validateChain(d, packet, { resolve }), [a, p]);
    if (mode !== 'embedded') assert.throws(() => validateChain(d, packet), { code: 'OBJECT_NOT_FOUND' });
    assert.throws(() => validateChain(d, packet, { resolve, requireActive: true }), { code: 'OBJECT_NOT_FOUND' });
    const status = (r) =>
      sign(
        { issuer: r.issuer, objectId: r.id, objectType: r.type, status: 'withdrawn', effectiveFrom: r.issuedAt },
        signers[r.issuer],
      );
    assert.throws(() => validateChain(d, packet, { resolve, status, requireActive: true }), {
      code: 'RESOURCE_WITHDRAWN',
    });
  }
  const wrong = sign({ ...p, subject: 'other' }, signers.farmer);
  const packet = envelope(ctx, { ...message, assurance: assuranceBundle([a, wrong]) }, signers.implementer);
  assert.throws(() => validateChain(d, packet), { code: 'INVALID_CONTEXT' });
});
