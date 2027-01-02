import { assertReply, callback, sign, digest } from './index.js';
import { check, requireThat } from './network.js';

export function decline(request, reason, signer) {
  requireThat(typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 500, 'INVALID_CONTEXT');
  return callback(request, { status: 'failed', error: { code: 'ACCESS_DENIED', message: reason.trim() } }, signer);
}
export function assertResult(directory, request, reply) {
  assertReply(request, reply);
  const { context: c, message: m } = request,
    r = reply.message;
  if (r.status === 'failed') return;
  const results = r.registrationResults ?? [r.evidenceManifest ?? r.claim ?? r.verificationResult ?? r.attestation];
  const same = (a, b) => requireThat(digest(a) === digest(b), 'INVALID_CONTEXT');
  if (c.action === 'register') requireThat(results.length === m.registrations.length, 'INVALID_CONTEXT');
  for (const [index, doc] of results.entries()) {
    directory.record(doc, c.receiver.partyId, c.action);
    same(doc.activityId, c.activityId);
    if (c.action === 'register') {
      const object = m.registrations[index].object;
      same(doc.objectId, object.id);
      const rejected = doc.status === 'rejected';
      if ('reservation' in doc || 'reservationRequest' in doc || (!rejected && directory.network.requiresReservation)) {
        const q = doc.reservationRequest;
        requireThat(
          q?.operation === 'reserve' &&
            q.issuer === doc.issuer &&
            q.applicationDigest === digest(request) &&
            doc.reservation?.decision === (rejected ? 'conflict' : 'reserved'),
        );
        verifyReservation(directory, q, doc.reservation);
        same(q.scope, check('ClaimScope', object.scope));
        same(q.scope.subjects, c.subjects);
      }
    }
    if (c.action === 'monitor') {
      same(doc.registration, m.registration);
      same(doc.subjects, c.subjects);
      same(doc.temporal, m.observationRequest.temporal);
    }
    if (c.action === 'report') {
      same(doc.evidence, m.evidence);
      same(doc.subject.ids, c.subjects);
      requireThat(
        m.claimTypes.some((t) => doc.type.includes(t)),
        'INVALID_CONTEXT',
      );
      requireThat(
        m.methodologies.some((method) => digest(method) === digest(doc.methodologyReference)),
        'INVALID_CONTEXT',
      );
    }
    if (c.action === 'verify') {
      same(doc.claim, m.claim);
      same(doc.verificationScope, m.verificationScope);
      requireThat(doc.independentOf.includes(c.sender.partyId), 'INDEPENDENCE_REQUIREMENT_FAILED');
      directory.independent(doc.issuer, doc.independentOf);
    }
    if (c.action === 'attest') {
      same(doc.claim, m.claim);
      same(doc.verificationResult, m.verificationResult);
    }
    if (doc.temporal) requireThat(doc.temporal.start <= doc.temporal.end, 'INVALID_CONTEXT');
  }
}
function validateRequest(directory, req, peer) {
  check('ReservationRequest', req);
  requireThat(peer === req.issuer && directory.network.coordinator(req.scope.namespace) === req.coordinator);
  directory.record(req, peer, 'register');
  requireThat(
    req.scope.start <= req.scope.end && (req.operation === 'reserve') === (req.previous === undefined),
    'INVALID_CONTEXT',
  );
}
export function verifyReservation(directory, req, result) {
  validateRequest(directory, req, req.issuer);
  directory.record(check('Reservation', result), req.coordinator, 'coordinator');
  requireThat(
    result.id === req.id &&
      result.requestDigest === digest(req) &&
      { reserve: ['reserved', 'conflict'], confirm: ['active', 'inactive'], release: ['released', 'inactive'] }[
        req.operation
      ].includes(result.decision),
    'INVALID_CONTEXT',
  );
  return result;
}
export function reserve(store, req, peer, signer) {
  const d = store.directory;
  validateRequest(d, req, peer);
  requireThat(req.coordinator === store.id);
  return store.transaction(() => {
    const prior = store.get('scope', req.id);
    if (prior) {
      requireThat(prior.result.requestDigest === digest(req), 'CONFLICTING_MESSAGE');
      return prior.result;
    }
    requireThat(Math.abs(Date.now() - Date.parse(req.proof.created)) <= 60000, 'INVALID_CONTEXT');
    const db = store.db,
      { namespace, subjects, profiles, start, end } = req.scope;
    let decision;
    if (req.operation === 'reserve') {
      const conflict = db.prepare(
        'SELECT 1 FROM dmrv_holds WHERE namespace=? AND subject=? AND profile=? AND start<=? AND end>=? LIMIT 1',
      );
      const overlaps = subjects.some((sub) => profiles.some((p) => conflict.get(namespace, sub, p, end, start)));
      decision = overlaps ? 'conflict' : 'reserved';
      if (!overlaps) {
        const save = db.prepare('INSERT INTO dmrv_holds VALUES (?,?,?,?,?,?)');
        for (const sub of subjects) for (const p of profiles) save.run(namespace, sub, p, start, end, req.id);
      }
    } else {
      const old = store.get('scope', req.previous);
      requireThat(
        old?.result.decision === 'reserved' &&
          old.issuer === peer &&
          old.binding === digest([req.applicationDigest, req.scope]),
      );
      const active = db.prepare('SELECT 1 FROM dmrv_holds WHERE reservation=? LIMIT 1').get(req.previous);
      decision = active ? 'active' : 'inactive';
      if (active && req.operation === 'release') {
        db.prepare('DELETE FROM dmrv_holds WHERE reservation=?').run(req.previous);
        decision = 'released';
      }
    }
    const result = sign(
      { type: 'Reservation', issuer: store.id, id: req.id, requestDigest: digest(req), decision },
      signer,
    );
    verifyReservation(d, req, result);
    store.put('scope', req.id, { issuer: peer, binding: digest([req.applicationDigest, req.scope]), result });
    store.log('scope:' + decision, result);
    return result;
  });
}
