import { randomUUID, randomInt } from 'node:crypto';
import { acknowledge, canonicalize, digest, validate, verify, envelope, ProtocolError } from './index.js';
import { check, requireThat } from './network.js';
import { assertResult } from './reservations.js';
import { validateChain } from './assurance.js';

const day = 86400000;
const packetOf = (row) => {
  const p = JSON.parse(row.packet);
  requireThat(row.fingerprint === digest(p), 'DIGEST_MISMATCH');
  return p;
};
export function verifyReceipt(directory, packet, receipt, status) {
  validate('Ack', receipt);
  const { context: c } = packet,
    role = c.receiver.role,
    party = c.receiver.partyId;
  const created = Date.parse(receipt.proof.created);
  requireThat(
    status === (c.correlationId ? 200 : 202) &&
      receipt.messageId === c.messageId &&
      receipt.receiver === party &&
      receipt.digest === digest(packet) &&
      Math.abs(Date.parse(receipt.receivedAt) - created) <= 60000 &&
      verify(receipt, directory.trust(party, receipt.proof.verificationMethod, role, created)),
    'INVALID_SIGNATURE',
  );
  return receipt;
}
export class Exchange {
  constructor(store, signer, assurance = {}) {
    this.assurance = assurance;
    this.store = store;
    this.signer = signer;
  }
  #row(id) {
    return this.store.db.prepare('SELECT * FROM dmrv_mail WHERE id=?').get(id);
  }
  #save(packet, incoming, peer, replacement, receivedUri) {
    const s = this.store,
      d = s.directory;
    const { context: c } = check('Envelope', packet),
      id = c.messageId,
      fp = digest(packet),
      direction = incoming ? 'in' : 'out';
    if (incoming) requireThat(peer === c.sender.partyId);
    return s.transaction(() => {
      // Check the actual listener before replaying even an existing receipt.
      let original;
      if (c.correlationId) {
        const request = this.#row(c.correlationId);
        requireThat(request && request.direction !== direction && !request.correlation, 'UNEXPECTED_CALLBACK');
        original = packetOf(request);
      }
      const uri = d.authenticate(packet, incoming, original);
      if (incoming && original) {
        const local = d.network.peer(s.id);
        if (local.callbackEndpoints?.[c.action]) requireThat(receivedUri, 'CALLBACK_URI_INVALID');
        requireThat((receivedUri ?? `${local.baseUrl}/${c.action}`) === uri, 'CALLBACK_URI_INVALID');
      }
      const old = this.#row(id);
      if (old) {
        requireThat(old.direction === direction && old.fingerprint === fp, 'CONFLICTING_MESSAGE');
        return incoming ? JSON.parse(old.receipt) : id;
      }
      const now = Date.now(),
        age = now - Date.parse(c.timestamp);
      if (c.profile === 'assurance-v1' && !c.correlationId) validateChain(d, packet, this.assurance);
      requireThat(age >= -60000 && age <= (incoming ? day : 300000), 'INVALID_CONTEXT');
      if (replacement) {
        requireThat(!s.get('replacement', replacement), 'CONFLICTING_REVISION');
        s.put('replacement', replacement, id);
        s.log('replacement', [replacement, id]);
      }
      if (c.correlationId) {
        requireThat(
          !s.db.prepare('SELECT 1 FROM dmrv_mail WHERE correlation=?').get(c.correlationId),
          'UNEXPECTED_CALLBACK',
        );
        assertResult(d, original, packet);
        if (c.profile === 'assurance-v1' && packet.message.status === 'completed') {
          validateChain(d, original, { ...this.assurance, requireActive: !incoming }, packet);
          if (!incoming) {
            const m = packet.message;
            const record =
              m.registrationResults?.[0] ?? m.evidenceManifest ?? m.claim ?? m.verificationResult ?? m.attestation;
            requireThat(!s.get('issued', record.id), 'CONFLICTING_REVISION');
            s.put('issued', record.id, record);
          }
        }
        // A callback can arrive before the request's HTTP receipt.
        s.db.prepare("UPDATE dmrv_mail SET state='complete',lease=NULL,error=NULL WHERE id=?").run(c.correlationId);
      }
      const receipt = incoming
        ? verifyReceipt(d, packet, acknowledge(packet, this.signer), c.correlationId ? 200 : 202)
        : null;
      s.db
        .prepare(
          'INSERT INTO dmrv_mail(id,direction,packet,fingerprint,state,created,due,receipt,correlation) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .run(
          id,
          direction,
          canonicalize(packet),
          fp,
          incoming ? 'received' : 'queued',
          now,
          now,
          receipt ? canonicalize(receipt) : null,
          c.correlationId ?? null,
        );
      s.log(incoming ? 'received' : 'queued', fp);
      return incoming ? receipt : id;
    });
  }
  receive(packet, authenticatedParty, receivedUri) {
    return this.#save(packet, true, authenticatedParty, undefined, receivedUri);
  }
  enqueue(packet) {
    return this.#save(packet, false);
  }
  replace(id, provider) {
    const original = this.#row(id);
    requireThat(
      original?.direction === 'out' && !original.correlation && original.state === 'complete',
      'INVALID_CONTEXT',
    );
    const { context: c, message } = packetOf(original);
    const response = this.store.db.prepare('SELECT * FROM dmrv_mail WHERE correlation=?').get(id);
    requireThat(
      response?.direction === 'in' && packetOf(response).message.status === 'failed' && provider !== c.receiver.partyId,
      'INVALID_CONTEXT',
    );
    const ctx = this.store.directory.network.context(
      provider,
      c.action,
      c.activityId,
      c.transactionId,
      c.subjects,
      c.callbackUri,
    );
    return this.#save(envelope({ ...ctx, profile: c.profile }, message, this.signer), false, null, id);
  }
  inbox() {
    return this.store.transaction(() =>
      this.store.db
        .prepare("SELECT * FROM dmrv_mail WHERE state='received' ORDER BY created,id LIMIT 100")
        .all()
        .map(packetOf),
    );
  }
  consume(id) {
    const s = this.store;
    s.transaction(() => {
      const row = this.#row(id);
      requireThat(row?.direction === 'in' && row.correlation && row.state === 'received', 'UNEXPECTED_CALLBACK');
      s.db.prepare("UPDATE dmrv_mail SET state='complete' WHERE id=?").run(id);
      s.log('consumed', id);
    });
  }
  reply(id) {
    return this.store.transaction(() => {
      const original = this.#row(id);
      requireThat(original?.direction === 'out' && !original.correlation, 'OBJECT_NOT_FOUND');
      const row = this.store.db.prepare("SELECT * FROM dmrv_mail WHERE correlation=? AND direction='in'").get(id);
      return row ? packetOf(row) : null;
    });
  }
  status(id) {
    return this.store.transaction(() => {
      const r = this.#row(id);
      requireThat(r, 'OBJECT_NOT_FOUND');
      return {
        state: r.state,
        attempts: r.attempts,
        due: r.due,
        error: r.error,
        receipt: r.receipt ? JSON.parse(r.receipt) : null,
      };
    });
  }
  problems() {
    return this.store.transaction(() =>
      this.store.db
        .prepare(
          "SELECT id,state,error FROM dmrv_mail WHERE state='dead' OR (state='waiting' AND due<=?) ORDER BY due LIMIT 100",
        )
        .all(Date.now())
        .map((r) => ({ ...r })),
    );
  }
  retry(id) {
    const s = this.store;
    s.transaction(() => {
      const row = this.#row(id),
        now = Date.now();
      requireThat(row?.state === 'dead' && now - Date.parse(packetOf(row).context.timestamp) < day, 'INVALID_CONTEXT');
      s.db.prepare("UPDATE dmrv_mail SET state='queued',attempts=0,due=?,error=NULL WHERE id=?").run(now, id);
      s.log('retry', id);
    });
  }
  claim() {
    const s = this.store;
    return s.transaction(() => {
      const now = Date.now();
      const r = s.db
        .prepare(
          "SELECT * FROM dmrv_mail WHERE state IN ('queued','sending') AND due<=? ORDER BY due,created,id LIMIT 1",
        )
        .get(now);
      if (!r) return null;
      const packet = packetOf(r),
        lease = randomUUID();
      if (r.attempts >= 12 || now - Date.parse(packet.context.timestamp) > day) {
        s.db.prepare("UPDATE dmrv_mail SET state='dead',lease=NULL,error='PROCESSING_TIMEOUT' WHERE id=?").run(r.id);
        s.log('dead', r.id);
        return null;
      }
      let endpoint, original;
      try {
        if (r.correlation) {
          const request = this.#row(r.correlation);
          requireThat(request?.direction === 'in', 'UNEXPECTED_CALLBACK');
          original = packetOf(request);
        }
        endpoint = s.directory.authenticate(packet, false, original);
      } catch (e) {
        if (!(e instanceof ProtocolError)) throw e;
        s.db.prepare("UPDATE dmrv_mail SET state='dead',lease=NULL,error=? WHERE id=?").run(e.code, r.id);
        s.log('dead', [r.id, e.code]);
        return null;
      }
      s.db
        .prepare("UPDATE dmrv_mail SET state='sending',lease=?,due=?,attempts=attempts+1 WHERE id=?")
        .run(lease, now + 60000, r.id);
      return { id: r.id, lease, packet, endpoint, ...(original ? { original } : {}) };
    });
  }
  settle(job, status, body) {
    const s = this.store;
    return s.transaction(() => {
      const r = this.#row(job.id);
      requireThat(r?.direction === 'out', 'INVALID_CONTEXT');
      const late = r.state === 'complete' && !r.receipt;
      if (!late) requireThat(r.state === 'sending' && r.lease === job.lease, 'CONFLICTING_REVISION');
      const now = Date.now(),
        packet = packetOf(r);
      let state,
        due = now,
        receipt = null,
        error = null;
      if (status === 200 || status === 202) {
        verifyReceipt(s.directory, packet, body, status);
        receipt = canonicalize(body);
        state = r.correlation || late ? 'complete' : 'waiting';
        if (state === 'waiting') due = now + day;
      } else {
        if (late) return 'complete';
        const retry = [0, 408, 429, 500, 502, 503, 504].includes(status) && r.attempts < 12;
        error = status === 0 ? 'PROCESSING_TIMEOUT' : `HTTP_${status}`;
        state = retry ? 'queued' : 'dead';
        const hint = body?.error?.retryAfterSeconds;
        due =
          now +
          Math.max(
            Number.isSafeInteger(hint) ? Math.min(hint, 86400) * 1000 : 0,
            randomInt(500, 1001) * Math.min(2 ** (r.attempts - 1), 900),
          );
      }
      s.db
        .prepare('UPDATE dmrv_mail SET state=?,due=?,receipt=?,error=?,lease=NULL WHERE id=?')
        .run(state, due, receipt, error, r.id);
      s.log(state, [r.id, r.attempts, error]);
      return state;
    });
  }
}
