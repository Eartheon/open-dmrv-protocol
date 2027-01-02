import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { canonicalize, actions, hash, mediaType, ProtocolError, digest, verify } from './index.js';
import { check, requireThat } from './network.js';
import { Vault, verifyBytes, verifyGrant } from './evidence.js';
import { reserve, verifyReservation } from './reservations.js';
import errors from './errors.json' with { type: 'json' };

const limit = 1048576;
const discovery = '/.well-known/open-dmrv';
const auxiliary = [
  '/scope/reservations',
  '/evidence/access-grants',
  '/evidence/read',
  '/evidence/consents',
  '/participation/invitations',
  '/participation/decisions',
  '/participation/disclosures',
];
// The network profile requires exact JCS bytes. Comparing against the input
// also rejects duplicate and escaped-equivalent object member names.
export function decode(bytes) {
  requireThat(bytes instanceof Uint8Array && bytes.length <= limit, 'PAYLOAD_TOO_LARGE');
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = JSON.parse(text);
    const walk = (v, depth) => {
      requireThat(depth <= 48, 'SCHEMA_INVALID');
      if (v && typeof v === 'object') for (const child of Object.values(v)) walk(child, depth + 1);
    };
    walk(value, 0);
    requireThat(canonicalize(value) === text, 'SCHEMA_INVALID');
    return value;
  } catch {
    throw new ProtocolError('SCHEMA_INVALID', 'Invalid network JSON');
  }
}
function json(status, value) {
  return { status, contentType: 'application/json', body: Buffer.from(canonicalize(value)) };
}
export function handle(exchange, { method, path, peer, body, contentType, idempotencyKey, origin }, adapters = {}) {
  const s = exchange.store;
  try {
    s.directory.live();
    const local = s.directory.network.peer(s.id);
    const listener = origin ?? local.baseUrl;
    const uri = listener + path;
    const custom = Object.values(local.callbackEndpoints ?? {}).some((urls) => urls.includes(uri));
    requireThat(
      path.startsWith('/') &&
        (listener === local.baseUrl || (custom && method === 'POST' && new URL(uri).origin === listener)),
      'CALLBACK_URI_INVALID',
    );
    if (method === 'GET' && path === discovery) {
      s.transaction(() => {});
      const caps = s.directory.network.capabilities(exchange.signer);
      s.directory.discover(s.id, caps);
      return json(200, caps);
    }
    requireThat(typeof peer === 'string' && peer, 'TOKEN_INVALID');
    s.directory.network.peer(peer);
    if (
      method === 'GET' &&
      adapters.resolve &&
      /^\/(registrations|evidence-manifests|claims|reports|verification-results|attestations|status)\/[^/?#]+$/.test(
        path,
      )
    ) {
      s.transaction(() => {});
      const [, collection, encoded] = path.split('/');
      const doc = adapters.resolve(collection, decodeURIComponent(encoded), peer);
      requireThat(doc, 'OBJECT_NOT_FOUND');
      return json(200, doc);
    }
    requireThat(method === 'POST', 'NOT_SUPPORTED');
    const action = path.slice(1);
    if (custom || (path === '/' + action && actions.includes(action))) {
      requireThat(contentType === mediaType, 'UNSUPPORTED_MEDIA_TYPE');
      const packet = decode(body);
      const verb = packet?.context?.action;
      requireThat(actions.includes(verb) && packet.context.messageId === idempotencyKey, 'INVALID_CONTEXT');
      const callback = verb.startsWith('on_');
      if (callback) s.directory.network.endpoint(s.id, verb, uri);
      else requireThat(listener === local.baseUrl && verb === action, 'INVALID_CONTEXT');
      return json(callback ? 200 : 202, exchange.receive(packet, peer, uri));
    }
    requireThat(auxiliary.includes(path), 'NOT_SUPPORTED');
    requireThat(contentType === 'application/json', 'UNSUPPORTED_MEDIA_TYPE');
    const doc = decode(body),
      vault = new Vault(s, exchange.signer);
    if (path.startsWith('/participation/')) {
      requireThat(adapters.participation, 'NOT_SUPPORTED');
      const invitation = path.endsWith('invitations');
      if (path.endsWith('disclosures')) {
        check('EvidenceRequest', doc);
        const created = Date.parse(doc.proof.created);
        const trust = s.directory.trust(peer, doc.proof.verificationMethod, doc.role, created);
        requireThat(
          doc.requester === peer &&
            Math.abs(Date.now() - created) <= 60000 &&
            verify(doc, { ...trust, purpose: 'authentication', challenge: doc.id }),
          'INVALID_SIGNATURE',
        );
      } else {
        check(invitation ? 'Activity' : 'Participation', doc);
        s.directory.record(doc, peer, invitation ? 'implement' : 'controller');
      }
      adapters.participation(doc, peer);
      return json(200, doc);
    }
    if (path === '/scope/reservations') return json(200, reserve(s, doc, peer, exchange.signer));
    if (path === '/evidence/consents') return json(200, vault.consent(doc, peer));
    if (path === '/evidence/access-grants') return json(201, vault.grant(doc, peer));
    requireThat(typeof adapters.read === 'function', 'EVIDENCE_UNAVAILABLE');
    const bytes = adapters.read(vault.redeem(doc, peer));
    requireThat(bytes?.length <= limit, 'PAYLOAD_TOO_LARGE');
    return { status: 200, contentType: 'application/octet-stream', body: verifyBytes(doc, bytes) };
  } catch (e) {
    const code = e instanceof ProtocolError && Object.hasOwn(errors, e.code) ? e.code : 'INTERNAL_ERROR';
    if (auxiliary.includes(path) && typeof peer === 'string') {
      try {
        s.transaction(() => s.log('denied', [peer, path, code]));
      } catch {
        return json(500, { ack: { status: 'NACK' }, error: { code: 'INTERNAL_ERROR', message: 'Audit unavailable' } });
      }
    }
    return json(errors[code], { ack: { status: 'NACK' }, error: { code, message: code } });
  }
}
export async function httpsCall(directory, party, path, doc, { ca, cert, key, token } = {}, original) {
  directory.live();
  const peer = directory.network.peer(party),
    action = path.slice(1),
    core = path.startsWith('/') && actions.includes(action);
  const query = /^\/status\/[a-zA-Z0-9%._~-]+$/.test(path) && doc == null;
  requireThat(path === discovery || auxiliary.includes(path) || core || query, 'NOT_SUPPORTED');
  requireThat(path === discovery || token || (cert && key), 'TOKEN_INVALID');
  if (auxiliary.includes(path)) {
    check(
      {
        '/scope/reservations': 'ReservationRequest',
        '/evidence/consents': 'Consent',
        '/evidence/access-grants': 'EvidenceRequest',
        '/evidence/read': 'EvidenceGrant',
        '/participation/invitations': 'Activity',
        '/participation/decisions': 'Participation',
        '/participation/disclosures': 'EvidenceRequest',
      }[path],
      doc,
    );
    requireThat(
      (path.startsWith('/participation/') || (doc.coordinator ?? doc.custodian) === party) &&
        (doc.issuer ?? doc.requester) === directory.network.localId,
      'INVALID_CONTEXT',
    );
  }
  if (path === '/participation/invitations') requireThat(doc.controllers.includes(party));
  const data = path === discovery || query ? null : Buffer.from(canonicalize(doc));
  requireThat(!data || data.length <= limit, 'PAYLOAD_TOO_LARGE');
  let destination = peer.baseUrl + path,
    pin = peer.tlsFingerprint;
  if (core) {
    requireThat(!peer.callbackEndpoints?.[action] || original, 'CALLBACK_URI_INVALID');
    destination = directory.authenticate(doc, false, original);
    requireThat(doc.context.receiver.partyId === party && doc.context.action === action, 'INVALID_CONTEXT');
    const origin = new URL(destination).origin;
    if (origin !== peer.baseUrl) {
      requireThat(!token && cert && key, 'TOKEN_INVALID');
      pin = peer.callbackTlsFingerprints?.[origin] ?? pin;
    }
  }
  const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  if (data)
    Object.assign(headers, { 'Content-Type': core ? mediaType : 'application/json', 'Content-Length': data.length });
  if (core) headers['Idempotency-Key'] = doc.context.messageId;
  return new Promise((resolve, reject) => {
    const req = request(
      destination,
      {
        method: data ? 'POST' : 'GET',
        headers,
        ca,
        cert,
        key,
        agent: false,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        signal: AbortSignal.timeout(15000),
        checkServerIdentity(host, certificate) {
          return (
            checkServerIdentity(host, certificate) ||
            (pin && pin !== 'sha256:' + hash(certificate.raw).toString('hex')
              ? new Error('Certificate mismatch')
              : undefined)
          );
        },
      },
      async (res) => {
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of res) {
            size += chunk.length;
            requireThat(size <= (core ? 65536 : limit), 'PAYLOAD_TOO_LARGE');
            chunks.push(chunk);
          }
          const status = res.statusCode,
            bytes = Buffer.concat(chunks);
          requireThat(status < 300 || status >= 400, 'INVALID_CONTEXT');
          const binary = status === 200 && path === '/evidence/read';
          requireThat(
            res.headers['content-type'] === (binary ? 'application/octet-stream' : 'application/json'),
            'UNSUPPORTED_MEDIA_TYPE',
          );
          const body = binary ? verifyBytes(doc, bytes) : decode(bytes);
          if (status >= 400) check('Nack', body);
          if (status < 300 && auxiliary.includes(path)) {
            requireThat(status === (path === '/evidence/access-grants' ? 201 : 200), 'INVALID_CONTEXT');
            if (path === '/scope/reservations') verifyReservation(directory, doc, body);
            if (path === '/evidence/access-grants') verifyGrant(directory, body, doc);
            if (path === '/evidence/consents' || path.startsWith('/participation/'))
              requireThat(digest(doc) === digest(body), 'DIGEST_MISMATCH');
          }
          if (status === 200 && path === discovery) directory.discover(party, body);
          resolve({ status, body });
        } catch (e) {
          reject(e);
        }
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}
export async function deliver(exchange, credentials) {
  const job = exchange.claim();
  if (!job) return null;
  const c = job.packet.context;
  try {
    const { status, body } = await httpsCall(
      exchange.store.directory,
      c.receiver.partyId,
      '/' + c.action,
      job.packet,
      credentials(c.receiver.partyId),
      job.original,
    );
    return exchange.settle(job, status, body);
  } catch (e) {
    if (e instanceof ProtocolError) {
      if (
        [
          'INVALID_SIGNATURE',
          'SCHEMA_INVALID',
          'INVALID_CONTEXT',
          'CALLBACK_URI_INVALID',
          'UNSUPPORTED_MEDIA_TYPE',
          'PAYLOAD_TOO_LARGE',
          'TOKEN_INVALID',
        ].includes(e.code)
      )
        exchange.settle(job, 400);
      throw e;
    }
    return exchange.settle(job, 0);
  }
}
