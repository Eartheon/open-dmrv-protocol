import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { canonicalize, mediaType } from '@open-dmrv/sdk';
import { Client, Provider, Network, Store, Exchange, handle, httpsCall } from '@open-dmrv/sdk/network';
import config from '../protocol/v0.3.0/network.example.json' with { type: 'json' };
import { fixture } from './network-fixture.mjs';

const base = 'https://implementer.example',
  hooks = 'https://hooks.example';
const routes = [base + '/api/review', hooks + '/team/on_register'];
const pin = 'sha256:' + 'a'.repeat(64);
test('Every typed action signs its selected callback and the provider independently enforces the route', (t) => {
  const { issue, directory, signers } = fixture();
  const cfg = structuredClone(config);
  const providers = {
    register: 'registry',
    monitor: 'field',
    report: 'field',
    verify: 'assurance',
    attest: 'authority',
  };
  cfg.participants[0].callbackEndpoints = Object.fromEntries(
    Object.keys(providers).map((verb) => [`on_${verb}`, [`${base}/on_${verb}`, `${hooks}/return/${verb}`]]),
  );
  const doc = issue({ config: cfg });
  const store = new Store(':memory:', directory('implementer', doc));
  t.after(() => store.close());
  const exchange = new Exchange(store, signers.implementer);
  const client = new Client(exchange);
  for (const [verb, provider] of Object.entries(providers)) {
    const { context, message } = JSON.parse(readFileSync(`protocol/v0.1.0/examples/${verb}.json`));
    const callbackUri = `${hooks}/return/${verb}`;
    const { activityId, subjects } = context;
    client[verb]({ provider, activityId, subjects, callbackUri, ...message });
    const { packet } = exchange.claim();
    assert.equal(packet.context.callbackUri, callbackUri);
    assert.deepEqual(packet.message, message);
    directory(provider, doc).authenticate(packet);
    assert.throws(() => directory(provider, issue()).authenticate(packet), { code: 'CALLBACK_URI_INVALID' });
  }
});
function policy(urls = routes) {
  const cfg = structuredClone(config);
  cfg.participants[0].callbackEndpoints = { on_register: urls };
  return cfg;
}
test('Directory restricts paths, roles, origin ownership and server-only pins', () => {
  for (const url of [
    'http://x.example/a',
    base + '/a?x',
    base + '/a#b',
    base + '/a/../b',
    base + '//x',
    base + '/a%2Fb',
    base + '/on_report',
    base + '/register',
    base + '/evidence/read',
    'https://registry.example/a',
    'https://127.1/ok',
  ]) {
    assert.throws(() => new Network(policy([url]), 'implementer'), url);
  }
  const cfg = policy();
  const [dev, other] = cfg.participants;
  dev.callbackTlsFingerprints = { [hooks]: pin };
  const network = new Network(cfg, 'implementer');
  assert.equal(network.endpoint('implementer', 'on_register'), routes[0]);
  assert.equal(network.endpoint('implementer', 'on_verify'), base + '/on_verify');
  assert.throws(() => network.certificateParty(pin), { code: 'TOKEN_INVALID' });
  other.tlsFingerprint = pin;
  assert.throws(() => new Network(cfg, 'implementer'), { code: 'CALLBACK_URI_INVALID' });
  delete other.tlsFingerprint;
  other.callbackEndpoints = { on_register: [hooks + '/other'] };
  assert.throws(() => new Network(cfg, 'implementer'), { code: 'CALLBACK_URI_INVALID' });
  other.callbackEndpoints = { on_monitor: [other.baseUrl + '/on_monitor'] };
  assert.throws(() => new Network(cfg, 'implementer'), { code: 'UNAUTHORISED_ROLE' });
});

test('Selected route survives refusal, retry and replacement; mismatched listeners and token forwarding fail', async (t) => {
  const { issue, directory, signers } = fixture(),
    doc = issue({ config: policy() });
  const exchange = (id) => {
    const store = new Store(':memory:', directory(id, doc));
    t.after(() => store.close());
    return new Exchange(store, signers[id]);
  };
  const x = exchange('implementer'),
    y = exchange('registry');
  const activityId = `urn:uuid:${randomUUID()}`;
  const send = (callbackUri) =>
    new Client(x).register({
      provider: 'registry',
      activityId,
      subjects: ['parcel'],
      callbackUri,
      registrations: [{ kind: 'Activity', object: { id: activityId } }],
    });
  assert.throws(() => send(base + '/on_register'), { code: 'CALLBACK_URI_INVALID' });
  assert.equal(x.claim(), null);
  const job = send(routes[1]),
    request = x.claim();
  assert.equal(request.packet.context.callbackUri, routes[1]);
  assert.ok(!Object.hasOwn(request.packet.message, 'callbackUri'));
  x.settle(request, 202, y.receive(request.packet, 'implementer'));
  new Provider(y).decline(y.inbox()[0], 'Outside mandate');
  const first = y.claim();
  assert.equal(first.endpoint, routes[1]);
  y.settle(first, 503);
  y.store.db.exec("UPDATE dmrv_mail SET due=0 WHERE state='queued'");
  const retry = y.claim();
  assert.equal(retry.endpoint, routes[1]);
  assert.deepEqual(retry.original, request.packet);
  assert.throws(() => y.store.directory.authenticate(retry.packet, false), { code: 'CALLBACK_URI_INVALID' });
  await assert.rejects(
    httpsCall(y.store.directory, 'implementer', '/on_register', retry.packet, { token: 'unrelated' }, retry.original),
    { code: 'TOKEN_INVALID' },
  );
  const post = (origin, path) =>
    handle(x, {
      method: 'POST',
      origin,
      path,
      peer: 'registry',
      body: Buffer.from(canonicalize(retry.packet)),
      contentType: mediaType,
      idempotencyKey: retry.id,
    });
  const wrong = () => post(base, '/api/review');
  assert.equal(JSON.parse(wrong().body).error.code, 'CALLBACK_URI_INVALID');
  assert.equal(x.reply(job.id), null);
  const ok = post(hooks, '/team/on_register');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok, post(hooks, '/team/on_register'));
  assert.equal(wrong().status, 400);
  assert.equal(y.settle(retry, 200, JSON.parse(ok.body)), 'complete');
  x.replace(job.id, 'alternate');
  assert.equal(x.claim().packet.context.callbackUri, routes[1]);
  const removed = directory('registry', issue({ serial: 2, config: policy([routes[0]]) }));
  assert.throws(() => removed.authenticate(retry.packet, false, retry.original), { code: 'CALLBACK_URI_INVALID' });
});
