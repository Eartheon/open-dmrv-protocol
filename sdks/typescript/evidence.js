import { randomUUID } from 'node:crypto';
import { digest, hash, sign, verify } from './index.js';
import { check, requireThat } from './network.js';

const asset = ['assetId', 'periodId', 'subject', 'expectedDigest'];
const scope = [...asset, 'custodian', 'requester', 'role', 'purpose'];
const key = (d) => digest(scope.map((k) => d[k]));
const match = (a, b, fields) => fields.every((k) => a[k] === b[k]);
export function verifyGrant(directory, grant, request) {
  check('EvidenceGrant', grant);
  check('EvidenceRequest', request);
  requireThat(match(grant, request, scope) && grant.requestDigest === digest(request), 'ACCESS_SCOPE_INSUFFICIENT');
  const created = Date.parse(grant.proof.created);
  requireThat(Date.now() < grant.expiresAt && grant.expiresAt <= created + 120000, 'ACCESS_GRANT_EXPIRED');
  const trust = directory.trust(request.custodian, grant.proof.verificationMethod, 'custodian', created);
  requireThat(verify(grant, { ...trust, purpose: 'capabilityDelegation' }), 'INVALID_SIGNATURE');
  return grant;
}
export function verifyBytes(grant, bytes) {
  requireThat(
    bytes instanceof Uint8Array && 'sha256:' + hash(bytes).toString('hex') === grant.expectedDigest,
    'DIGEST_MISMATCH',
  );
  return bytes;
}
export class Vault {
  constructor(store, signer) {
    this.store = store;
    this.signer = signer;
  }
  register(policy) {
    check('AssetPolicy', policy);
    const s = this.store;
    return s.transaction(() => {
      requireThat(
        s.directory.network.peer(policy.controller).roles.includes('controller') &&
          s.directory.network.peer(s.id).roles.includes('custodian'),
      );
      requireThat(
        !s.get('asset', policy.assetId) && !s.get('retired', digest(policy.assetId)) && policy.deleteAfter > Date.now(),
        'CONFLICTING_REVISION',
      );
      s.put('asset', policy.assetId, policy);
      s.log('asset', policy);
    });
  }
  purge(remove) {
    const s = this.store;
    const expired = s.transaction(() =>
      s.db
        .prepare(
          "SELECT id FROM dmrv_state WHERE category='asset' AND json_extract(body,'$.deleteAfter')<=? ORDER BY id LIMIT 100",
        )
        .all(Date.now()),
    );
    let count = 0;
    for (const { id } of expired) {
      // Removal must be idempotent. A crash here leaves access blocked by deleteAfter.
      requireThat(remove(id) === true, 'EVIDENCE_UNAVAILABLE');
      s.transaction(() => {
        const asset = s.get('asset', id);
        if (!asset) return;
        requireThat(asset.deleteAfter <= Date.now(), 'INVALID_CONTEXT');
        s.db
          .prepare(
            `DELETE FROM dmrv_state WHERE category='grant-index' AND id IN
          (SELECT json_extract(body,'$.grant.id') FROM dmrv_state WHERE category='grant' AND json_extract(body,'$.grant.assetId')=?)`,
          )
          .run(id);
        s.db
          .prepare(
            `DELETE FROM dmrv_state WHERE (category IN ('asset','consent') AND json_extract(body,'$.assetId')=?)
          OR (category='grant' AND json_extract(body,'$.grant.assetId')=?)`,
          )
          .run(id, id);
        s.put('retired', digest(id), true);
        s.log('purged', id);
        count++;
      });
    }
    return count;
  }
  #policy(doc) {
    const p = this.store.get('asset', doc.assetId);
    requireThat(
      p && match(doc, p, asset) && doc.custodian === this.store.id && p.deleteAfter > Date.now(),
      'ACCESS_SCOPE_INSUFFICIENT',
    );
    return p;
  }
  consent(doc, peer) {
    check('Consent', doc);
    const s = this.store;
    return s.transaction(() => {
      const p = this.#policy(doc);
      requireThat(peer === p.controller);
      s.directory.record(doc, peer, 'controller');
      const previous = s.get('consent', key(doc));
      if (previous && digest(previous) === digest(doc)) return previous;
      requireThat(doc.revision === (previous?.revision ?? 0) + 1, 'CONFLICTING_REVISION');
      if (doc.decision === 'grant')
        requireThat(
          doc.expiresAt > Date.now() &&
            doc.expiresAt <= p.deleteAfter &&
            s.directory.network.peer(doc.requester).roles.includes(doc.role),
        );
      s.put('consent', key(doc), doc);
      s.log(doc.decision, doc);
      return doc;
    });
  }
  #authorize(req, peer) {
    const s = this.store,
      p = this.#policy(req),
      d = s.directory;
    const consent = s.get('consent', key(req));
    requireThat(
      peer === req.requester && consent?.decision === 'grant' && consent.expiresAt > Date.now(),
      'ACCESS_SCOPE_INSUFFICIENT',
    );
    d.record(consent, p.controller, 'controller');
    const trust = d.trust(peer, req.proof.verificationMethod, req.role, Date.parse(req.proof.created));
    requireThat(verify(req, { ...trust, purpose: 'authentication', challenge: req.id }), 'INVALID_SIGNATURE');
    return consent;
  }
  grant(request, peer) {
    check('EvidenceRequest', request);
    const s = this.store;
    return s.transaction(() => {
      const c = this.#authorize(request, peer);
      const existing = s.get('grant', request.id);
      if (existing) {
        requireThat(!existing.used && existing.grant.consentDigest === digest(c), 'ACCESS_DENIED');
        return verifyGrant(s.directory, existing.grant, request);
      }
      requireThat(Math.abs(Date.now() - Date.parse(request.proof.created)) <= 60000, 'INVALID_CONTEXT');
      const doc = {
        ...Object.fromEntries(scope.map((k) => [k, request[k]])),
        type: 'EvidenceGrant',
        id: `urn:uuid:${randomUUID()}`,
        requestDigest: digest(request),
        consentDigest: digest(c),
        expiresAt: Math.min(c.expiresAt, Date.now() + 120000),
      };
      const grant = verifyGrant(s.directory, sign(doc, { ...this.signer, purpose: 'capabilityDelegation' }), request);
      s.put('grant', request.id, { grant, request, used: false });
      s.put('grant-index', grant.id, request.id);
      s.log('issued', grant);
      return grant;
    });
  }
  redeem(grant, peer) {
    check('EvidenceGrant', grant);
    const s = this.store;
    return s.transaction(() => {
      const id = s.get('grant-index', grant.id),
        row = id && s.get('grant', id);
      requireThat(row && !row.used && digest(row.grant) === digest(grant));
      const c = this.#authorize(row.request, peer);
      requireThat(digest(c) === grant.consentDigest);
      verifyGrant(s.directory, grant, row.request);
      s.put('grant', id, { ...row, used: true });
      s.log('redeemed', grant);
      return grant.assetId;
    });
  }
}
