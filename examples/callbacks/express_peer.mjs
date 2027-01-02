// Express receives exact request bytes; JSON middleware would lose the wire representation.
import express from 'express';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { digest, hash } from '@open-dmrv/sdk';
import { Client, Directory, Exchange, Provider, Store, deliver, handle } from '@open-dmrv/sdk/network';

const [home, pub] = process.argv.slice(2);
const read = (dir, file) => readFileSync(join(dir, file));
const directory = new Directory(
  JSON.parse(read(pub, 'directory.json')),
  JSON.parse(read(pub, 'anchor.json')),
  'express',
  1,
);
const tls = { ca: read(pub, 'ca.pem'), cert: read(pub, 'express.pem'), key: read(home, 'tls.key') };
const store = new Store(join(home, 'mail.sqlite'), directory);
const exchange = new Exchange(store, {
  domain: directory.network.proofDomain,
  verificationMethod: 'urn:dmrv:lan:express#1',
  privateKey: read(home, 'signing.key').toString(),
});
const urls = directory.network.peer(store.id).callbackEndpoints.on_verify;
const received = [];
async function listen(origin) {
  const app = express();
  app.disable('x-powered-by');
  const url = new URL(origin);
  app.use((req, res, next) => {
    if (
      req.headers.host !== url.host ||
      req.headers['transfer-encoding'] ||
      req.headers['content-encoding'] ||
      ['content-type', 'idempotency-key', 'content-length'].some((k) => req.headersDistinct[k]?.length !== 1)
    )
      return res.sendStatus(400);
    try {
      res.locals.peer = directory.network.certificateParty(
        'sha256:' + hash(req.socket.getPeerCertificate().raw).toString('hex'),
      );
    } catch {
      return res.sendStatus(403);
    }
    next();
  });
  app.use(express.raw({ type: () => true, limit: 1048576, inflate: false }));
  app.use((req, res) => {
    const { status, contentType, body } = handle(exchange, {
      origin,
      method: req.method,
      path: req.originalUrl,
      peer: res.locals.peer,
      body: req.body,
      contentType: req.headers['content-type'],
      idempotencyKey: req.headers['idempotency-key'],
    });
    if (status === 200) received.push(origin + req.originalUrl);
    res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }).end(body);
  });
  const server = createServer({ ...tls, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' }, app);
  server.listen(Number(url.port), url.hostname);
  await once(server, 'listening');
  return server;
}

async function worker() {
  const provider = new Provider(exchange),
    sent = [];
  while (received.length < 2 || sent.length < 2 || !sent.every((id) => exchange.status(id).receipt)) {
    for (const request of provider.pending('verify')) {
      sent.push(
        provider.respondToVerification(request, {
          claim: request.message.claim,
          verificationScope: request.message.verificationScope,
          independentOf: [request.context.sender.partyId],
          procedure: 'urn:example:routing-only',
          outcome: 'unable_to_verify',
          findings: [{ code: 'DEMO', severity: 'information', message: 'No evidence supplied.' }],
        }),
      );
    }
    await deliver(exchange, () => tls);
    await delay(50);
  }
}
async function submit() {
  const client = new Client(exchange);
  for (const callbackUri of [undefined, urls[1]]) {
    const job = client.verify({
      provider: 'fastapi',
      activityId: `urn:uuid:${randomUUID()}`,
      subjects: ['demo'],
      claim: { id: `urn:uuid:${randomUUID()}`, digest: digest('synthetic') },
      verificationScope: ['authenticity'],
      callbackUri,
    });
    await job.waitForAcknowledgement();
    assert.equal((await job.waitForResult()).outcome, 'unable_to_verify');
  }
}
const servers = [];
try {
  for (const url of urls) servers.push(await listen(new URL(url).origin));
  console.log('ready');
  await Promise.all([worker(), submit()]);
  assert.deepEqual(received, urls);
  console.log('Express received:', ...received);
} finally {
  for (const server of servers) server.close();
  store.close();
}
