import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import schema from './network.json' with { type: 'json' };
import { createPublicKey } from 'node:crypto';
import {
  ProtocolError,
  sign,
  validate,
  version,
  mediaType,
  verify,
  verifyEnvelope,
  digest,
  actions,
  assertReply,
} from './index.js';

export const release = '0.3.0';
export { Client, Provider, Submission } from './client.js';
export { assuranceBundle, validateChain, basis, reference, revisionHistory } from './assurance.js';
export { Store } from './state.js';
export { Exchange, verifyReceipt } from './delivery.js';
export { handle, deliver, httpsCall, decode } from './rest.js';
export { Vault, verifyBytes, verifyGrant } from './evidence.js';
export { reserve, verifyReservation, decline, assertResult } from './reservations.js';
const ajv = formats(new Ajv({ strict: true, allowUnionTypes: true, ownProperties: true })).addSchema(schema);
export function requireThat(value, code = 'ACCESS_DENIED') {
  if (!value) throw new ProtocolError(code, code);
}
export function check(name, value) {
  requireThat(
    Object.hasOwn(schema.$defs, name) && ajv.getSchema(`${schema.$id}#/$defs/${name}`)(value),
    'SCHEMA_INVALID',
  );
  return value;
}
function validOrigin(origin) {
  try {
    const parsed = new URL(origin);
    return (
      parsed.origin === origin &&
      parsed.port !== '0' &&
      parsed.hostname.length <= 253 &&
      parsed.hostname.split('.').every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    );
  } catch {
    return false;
  }
}
export function receivingRole(action) {
  return action.startsWith('on_') ? 'implement' : action;
}
export class Network {
  #parties = new Map();
  #authorities = new Map();
  #certs = new Map();
  constructor(config, localId) {
    check('NetworkConfig', config);
    const origins = new Map(),
      agents = new Set();
    for (const p of structuredClone(config.participants)) {
      requireThat(
        validOrigin(p.baseUrl) && !origins.has(p.baseUrl) && !agents.has(p.agentId) && !this.#parties.has(p.partyId),
        'INVALID_CONTEXT',
      );
      requireThat(
        p.actions.every((a) => p.roles.includes(receivingRole(a))),
        'UNAUTHORISED_ROLE',
      );
      this.#parties.set(p.partyId, p);
      requireThat(p.profiles.includes('assurance-v1') === Boolean(p.bundleModes), 'PROFILE_NOT_SUPPORTED');
      if (p.tlsFingerprint) {
        requireThat(!this.#certs.has(p.tlsFingerprint), 'INVALID_CONTEXT');
        this.#certs.set(p.tlsFingerprint, p.partyId);
      }
      origins.set(p.baseUrl, p.partyId);
      agents.add(p.agentId);
    }
    const pins = new Map(this.#certs);
    for (const p of this.#parties.values()) {
      const extra = new Set();
      for (const [action, urls] of Object.entries(p.callbackEndpoints ?? {})) {
        requireThat(p.actions.includes(action), 'UNAUTHORISED_ROLE');
        for (const url of urls) {
          const origin = url.slice(0, url.indexOf('/', 8)),
            path = url.slice(origin.length);
          requireThat(
            validOrigin(origin) &&
              !path.split('/').some((x) => x === '.' || x === '..') &&
              (!actions.includes(path.slice(1)) || path === '/' + action) &&
              !/^\/(scope|participation|evidence|\.well-known)(\/|$)/.test(path),
            'CALLBACK_URI_INVALID',
          );
          requireThat(!origins.has(origin) || origins.get(origin) === p.partyId, 'CALLBACK_URI_INVALID');
          origins.set(origin, p.partyId);
          if (origin !== p.baseUrl) extra.add(origin);
        }
      }
      for (const [origin, pin] of Object.entries(p.callbackTlsFingerprints ?? {})) {
        requireThat(extra.has(origin) && (!pins.has(pin) || pins.get(pin) === p.partyId), 'CALLBACK_URI_INVALID');
        pins.set(pin, p.partyId);
      }
    }
    this.domain = config.domain;
    for (const { namespace, coordinator } of config.authorities) {
      requireThat(
        !this.#authorities.has(namespace) && this.peer(coordinator).roles.includes('coordinator'),
        'INVALID_CONTEXT',
      );
      this.#authorities.set(namespace, coordinator);
    }
    this.proofDomain = config.proofDomain;
    this.localId = this.peer(localId).partyId;
    Object.freeze(this);
  }
  peer(id) {
    requireThat(this.#parties.has(id), 'UNAUTHORISED_ROLE');
    return structuredClone(this.#parties.get(id));
  }
  certificateParty(fingerprint) {
    requireThat(this.#certs.has(fingerprint), 'TOKEN_INVALID');
    return this.#certs.get(fingerprint);
  }
  coordinator(namespace) {
    requireThat(this.#authorities.has(namespace), 'INVALID_CONTEXT');
    return this.#authorities.get(namespace);
  }
  get requiresReservation() {
    return this.#authorities.size > 0;
  }
  endpoint(id, action, callbackUri) {
    const peer = this.peer(id);
    requireThat(peer.actions.includes(action), 'UNAUTHORISED_ROLE');
    const allowed = peer.callbackEndpoints?.[action] ?? [`${peer.baseUrl}/${action}`];
    if (callbackUri === undefined) return allowed[0];
    requireThat(action.startsWith('on_') && allowed.includes(callbackUri), 'CALLBACK_URI_INVALID');
    return callbackUri;
  }
  context(id, action, activityId, transactionId, subjects, callbackUri) {
    requireThat(!action.startsWith('on_'), 'INVALID_CONTEXT');
    const party = (p, role) => ({ partyId: p.partyId, agentId: p.agentId, role });
    this.endpoint(id, action);
    return {
      domain: this.domain,
      action,
      profile: 'core',
      activityId,
      transactionId,
      subjects,
      sender: party(this.peer(this.localId), 'implement'),
      receiver: party(this.peer(id), action),
      callbackUri: this.endpoint(this.localId, `on_${action}`, callbackUri),
    };
  }
  route(packet, incoming = true, original) {
    const { context: c } = check('Envelope', packet);
    const a = this.peer(c.sender.partyId),
      b = this.peer(c.receiver.partyId);
    const callback = c.action.startsWith('on_'),
      verb = c.action.replace(/^on_/, '');
    for (const p of [a, b]) {
      requireThat(p.profiles.includes(c.profile), 'PROFILE_NOT_SUPPORTED');
      if (!callback && c.profile === 'assurance-v1')
        requireThat(p.bundleModes.includes(packet.message.assurance.mode), 'PROFILE_NOT_SUPPORTED');
    }
    requireThat(
      c.domain === this.domain &&
        this.localId === (incoming ? b : a).partyId &&
        c.sender.agentId === a.agentId &&
        c.receiver.agentId === b.agentId,
      'INVALID_CONTEXT',
    );
    requireThat(
      c.sender.role === (callback ? verb : 'implement') && c.receiver.role === receivingRole(c.action),
      'UNAUTHORISED_ROLE',
    );
    if (callback) this.endpoint(a.partyId, verb);
    else this.endpoint(a.partyId, `on_${verb}`, c.callbackUri);
    if (c.action === 'monitor') {
      const { start, end } = packet.message.observationRequest.temporal;
      requireThat(start <= end, 'INVALID_CONTEXT');
    }
    if (verb === 'verify') requireThat(a.organizationId !== b.organizationId, 'INDEPENDENCE_REQUIREMENT_FAILED');
    if (original !== undefined) {
      requireThat(callback, 'INVALID_CONTEXT');
      assertReply(original, packet);
      return this.endpoint(b.partyId, c.action, original.context.callbackUri);
    }
    // A callback has no URI of its own. Never guess among configured routes.
    requireThat(!b.callbackEndpoints?.[c.action], 'CALLBACK_URI_INVALID');
    return this.endpoint(b.partyId, c.action);
  }
  capabilities(signer) {
    const { partyId, agentId, actions, profiles, baseUrl } = this.peer(this.localId);
    return validate(
      'Capabilities',
      sign(
        {
          protocol: 'org.open-dmrv',
          version,
          mediaType,
          partyId,
          agentId,
          actions,
          profiles,
          baseUrl,
          retentionDays: 30,
          issuedAt: new Date().toISOString(),
          verificationMethods: [signer.verificationMethod],
        },
        signer,
      ),
    );
  }
}
const skew = 60000;
export class Directory {
  #keys = new Map();
  constructor(document, anchor, localId, minimumSerial) {
    check('TrustDirectory', document);
    const { issuer, serial, issuedAt, expiresAt, config, keys } = document;
    requireThat(
      issuer === anchor.issuer &&
        config.proofDomain === anchor.domain &&
        config.domain === anchor.businessDomain &&
        verify(document, {
          domain: anchor.domain,
          verificationMethod: anchor.verificationMethod,
          publicKey: anchor.publicKey,
        }),
      'INVALID_SIGNATURE',
    );
    requireThat(
      Number.isSafeInteger(minimumSerial) && minimumSerial >= 1 && serial >= minimumSerial,
      'CONFLICTING_REVISION',
    );
    requireThat(
      issuedAt <= Date.now() + skew &&
        issuedAt < expiresAt &&
        expiresAt - issuedAt <= 86400000 &&
        Math.abs(Date.parse(document.proof.created) - issuedAt) <= skew,
      'INVALID_CONTEXT',
    );
    this.network = new Network(config, localId);
    this.serial = serial;
    this.fingerprint = digest(document);
    this.expiresAt = expiresAt;
    const publicKeys = new Set([createPublicKey(anchor.publicKey).export({ type: 'spki', format: 'pem' })]);
    for (const entry of structuredClone(keys)) {
      const member = this.network.peer(entry.partyId);
      requireThat(
        entry.roles.every((r) => member.roles.includes(r)) && entry.validFrom < entry.validUntil,
        'UNAUTHORISED_ROLE',
      );
      requireThat(entry.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'), 'INVALID_SIGNATURE');
      const key = createPublicKey(entry.publicKey);
      const pem = key.export({ type: 'spki', format: 'pem' });
      requireThat(
        key.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
          !publicKeys.has(pem) &&
          !this.#keys.has(entry.verificationMethod) &&
          entry.verificationMethod !== anchor.verificationMethod,
        'INVALID_SIGNATURE',
      );
      this.#keys.set(entry.verificationMethod, { ...entry, publicKey: pem });
      publicKeys.add(pem);
    }
    this.live();
    Object.freeze(this);
  }
  live() {
    requireThat(Date.now() < this.expiresAt, 'EXPIRED_KEY');
  }
  trust(party, method, role, created, observedAt) {
    this.live();
    const k = this.#keys.get(method);
    requireThat(k?.partyId === party && (!role || k.roles.includes(role)), 'UNAUTHORISED_ROLE');
    const now = Date.now(),
      seen = observedAt ?? now;
    requireThat(
      Number.isSafeInteger(seen) && seen <= now && Number.isSafeInteger(created) && created <= seen + skew,
      'INVALID_CONTEXT',
    );
    requireThat(
      created >= k.validFrom && seen >= k.validFrom && created < k.validUntil && seen < k.validUntil,
      'EXPIRED_KEY',
    );
    requireThat(k.revokedAt === undefined || Math.max(created, seen) < k.revokedAt, 'REVOKED_KEY');
    return { publicKey: k.publicKey, verificationMethod: method, domain: this.network.proofDomain };
  }
  record(doc, party, role, observedAt) {
    requireThat(doc?.issuer === party, 'UNAUTHORISED_ROLE');
    const trust = this.trust(party, doc.proof?.verificationMethod, role, Date.parse(doc.proof?.created), observedAt);
    requireThat(verify(doc, trust), 'INVALID_SIGNATURE');
    return doc;
  }
  authenticate(packet, incoming = true, original) {
    const endpoint = this.network.route(packet, incoming, original);
    const { context: c, proof: p } = packet;
    const created = Date.parse(p.created);
    requireThat(Math.abs(Date.parse(c.timestamp) - created) <= skew, 'INVALID_CONTEXT');
    verifyEnvelope(packet, this.trust(c.sender.partyId, p.verificationMethod, c.sender.role, created));
    if (original !== undefined) this.authenticate(original, !incoming);
    return endpoint;
  }
  discover(id, document) {
    const p = this.network.peer(id),
      d = validate('Capabilities', document);
    const ts = Date.parse(d.issuedAt),
      created = Date.parse(d.proof.created);
    requireThat(
      Math.abs(ts - created) <= skew &&
        Math.abs(Date.now() - ts) <= 300000 &&
        ['partyId', 'agentId', 'baseUrl', 'actions', 'profiles'].every((k) => digest(d[k]) === digest(p[k])) &&
        d.verificationMethods.includes(d.proof.verificationMethod),
      'INVALID_CONTEXT',
    );
    requireThat(verify(d, this.trust(id, d.proof.verificationMethod, null, created)), 'INVALID_SIGNATURE');
    for (const method of d.verificationMethods) this.trust(id, method, null, created);
    return p;
  }
  independent(verifier, otherParties) {
    const v = this.network.peer(verifier);
    requireThat(
      v.roles.includes('verify') &&
        otherParties.length > 0 &&
        otherParties.every((id) => this.network.peer(id).organizationId !== v.organizationId),
      'INDEPENDENCE_REQUIREMENT_FAILED',
    );
  }
}
