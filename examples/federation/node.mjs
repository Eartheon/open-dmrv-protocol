// Private LAN lab. No remote operator API. Use participant.py for local decisions.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { randomUUID, X509Certificate } from 'node:crypto';
import { hash, envelope, sign } from '@open-dmrv/sdk';
import { Directory, Exchange, Store, deliver, handle, httpsCall, Provider } from '@open-dmrv/sdk/network';

const [home, pub, serial, command, arg, alias] = process.argv.slice(2);
const read = (dir, file) => readFileSync(join(dir, file));
const party = read(home, 'party').toString();
const d = new Directory(
  JSON.parse(read(pub, 'directory.json')),
  JSON.parse(read(pub, 'anchor.json')),
  party,
  Number(serial),
);
const tls = { ca: read(pub, 'ca.pem'), cert: read(pub, `${party}.pem`), key: read(home, 'tls.key') };
const fingerprint = (bytes) => 'sha256:' + hash(bytes).toString('hex');
if (d.network.certificateParty(fingerprint(new X509Certificate(tls.cert).raw)) !== party)
  throw Error('Wrong TLS identity');
const signer = {
  domain: d.network.proofDomain,
  privateKey: read(home, 'signing.key').toString(),
  verificationMethod: `urn:dmrv:lan:${party}#1`,
};
d.discover(party, d.network.capabilities(signer));
const store = new Store(join(home, 'mail.sqlite'), d);
const statuses = new Map();
const x = new Exchange(store, signer, { status: (r) => statuses.get(r.id) });
function resolve(collection, id, peer) {
  if (
    collection !== 'status' ||
    !d.network
      .peer(peer)
      .roles.some((r) => ['implement', 'register', 'monitor', 'report', 'verify', 'attest'].includes(r))
  )
    return null;
  return store.transaction(() => {
    const r = store.get('issued', id);
    if (!r) return null;
    return sign(
      {
        objectId: id,
        objectType: Array.isArray(r.type) ? 'Claim' : r.type,
        issuer: party,
        status: store.get('withdrawn', id) ? 'withdrawn' : 'active',
        effectiveFrom: r.issuedAt,
      },
      signer,
    );
  });
}
const uid = () => `urn:uuid:${randomUUID()}`;
function serve() {
  const url = new URL(d.network.peer(party).baseUrl);
  const server = createServer(
    {
      ...tls,
      minVersion: 'TLSv1.2',
      requestCert: true,
      rejectUnauthorized: true,
      requestTimeout: 15000,
      headersTimeout: 10000,
      handshakeTimeout: 5000,
    },
    async (req, res) => {
      try {
        const peer = d.network.certificateParty(fingerprint(req.socket.getPeerCertificate().raw));
        if (
          req.headers['transfer-encoding'] ||
          req.headers['content-encoding'] ||
          Number(req.headers['content-length'] ?? 0) > 1048576
        ) {
          res.writeHead(413, { connection: 'close' }).end();
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { status, contentType, body } = handle(
          x,
          {
            peer,
            body: Buffer.concat(chunks),
            method: req.method,
            path: req.url,
            contentType: req.headers['content-type'],
            idempotencyKey: req.headers['idempotency-key'],
          },
          { resolve },
        );
        res
          .writeHead(status, {
            'Content-Type': contentType,
            'Cache-Control': 'no-store',
            'Content-Length': body.length,
          })
          .end(body);
      } catch {
        res.writeHead(401, { connection: 'close' }).end();
      }
    },
  );
  server.maxConnections = 32;
  server.setTimeout(15000, (s) => s.destroy());
  server.listen(Number(url.port || 443), arg || url.hostname, () => console.log('ready ' + url.origin));
  if (command === 'serve') {
    const pump = async () => {
      try {
        await deliver(x, () => tls);
      } catch (e) {
        console.error(e.code ?? 'Delivery error');
      }
      setTimeout(pump, 500);
    };
    void pump();
  }
}
if (command === 'serve' || command === 'listen') serve();
else
  try {
    if (command === 'discover') {
      const { status, body } = await httpsCall(d, arg, '/.well-known/open-dmrv', undefined, tls);
      if (status !== 200) throw Error(`Discovery failed: ${status}`);
      console.log(JSON.stringify(body));
    } else if (command === 'register') {
      const activity = uid();
      const scope = { namespace: 'land', subjects: [alias], profiles: ['SOC'], start: '2027-01-01', end: '2027-12-31' };
      const ctx = d.network.context(arg, 'register', activity, uid(), scope.subjects);
      console.log(
        x.enqueue(envelope(ctx, { registrations: [{ kind: 'Activity', object: { id: activity, scope } }] }, signer)),
      );
    } else if (command === 'respond') {
      const { id, result, status } = JSON.parse(readFileSync(0, 'utf8'));
      for (const s of status) statuses.set(s.objectId, s);
      const req = x.inbox().find((r) => r.context.messageId === id);
      const method = {
        monitor: 'respondToMonitoring',
        report: 'respondToReport',
        verify: 'respondToVerification',
        attest: 'respondToAttestation',
      }[req.context.action];
      console.log(new Provider(x)[method](req, result));
    } else if (command === 'dispatch') console.log(await deliver(x, () => tls));
    else if (command === 'inbox') console.log(JSON.stringify(x.inbox()));
    else
      throw Error(
        'Expected HOME PUBLIC MIN_SERIAL serve|listen|register|discover|dispatch|inbox [peer or bind host] [parcel alias]',
      );
  } finally {
    store.close();
  }
