import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { callback, envelope, sign, ProtocolError } from './index.js';
import { basis } from './assurance.js';
import { decline } from './reservations.js';
import { requireThat } from './network.js';

const uid = () => `urn:uuid:${randomUUID()}`;
const fields = {
  register: 'registrationResults',
  monitor: 'evidenceManifest',
  report: 'claim',
  verify: 'verificationResult',
  attest: 'attestation',
};
const types = {
  register: 'RegistrationResult',
  monitor: 'EvidenceManifest',
  report: ['Claim'],
  verify: 'VerificationResult',
  attest: 'Attestation',
};
export class Submission {
  constructor(exchange, id) {
    this.exchange = exchange;
    this.id = id;
  }
  status() {
    return this.exchange.status(this.id);
  }
  result() {
    const reply = this.exchange.reply(this.id);
    if (!reply) return null;
    const m = reply.message;
    if (m.status === 'failed') throw new ProtocolError(m.error.code, m.error.message);
    return m[fields[reply.context.action.slice(3)]];
  }
  async #wait(read, { timeoutMs = 30000, signal } = {}) {
    requireThat(Number.isSafeInteger(timeoutMs) && timeoutMs >= 0, 'INVALID_CONTEXT');
    const until = performance.now() + timeoutMs;
    while (true) {
      signal?.throwIfAborted();
      const result = read();
      if (result) return result;
      if (this.status().state === 'dead') throw new ProtocolError('CALLBACK_DELIVERY_FAILED', 'Dead delivery');
      const left = until - performance.now();
      if (left <= 0) throw new ProtocolError('PROCESSING_TIMEOUT', 'Wait expired; delivery remains durable');
      await delay(Math.min(150, left), undefined, { signal });
    }
  }
  waitForAcknowledgement(options) {
    return this.#wait(() => this.status().receipt, options);
  }
  waitForResult(options) {
    return this.#wait(() => this.result(), options);
  }
}

export class Client {
  constructor(exchange) {
    this.exchange = exchange;
  }
  #submit(action, { provider, activityId, subjects, transactionId = uid(), assurance, callbackUri, ...inputs }) {
    const ctx = this.exchange.store.directory.network.context(
      provider,
      action,
      activityId,
      transactionId,
      subjects,
      callbackUri,
    );
    if (assurance !== undefined) {
      ctx.profile = 'assurance-v1';
      inputs.assurance = assurance;
    }
    const packet = envelope(ctx, inputs, this.exchange.signer);
    return new Submission(this.exchange, this.exchange.enqueue(packet));
  }
  register(input) {
    return this.#submit('register', input);
  }
  monitor(input) {
    return this.#submit('monitor', input);
  }
  report(input) {
    return this.#submit('report', input);
  }
  verify(input) {
    return this.#submit('verify', input);
  }
  attest(input) {
    return this.#submit('attest', input);
  }
}
export class Provider {
  constructor(exchange) {
    this.exchange = exchange;
  }
  pending(action) {
    return this.exchange.inbox().filter((p) => p.context.action === action);
  }
  decline(request, reason) {
    this.exchange.store.directory.authenticate(request);
    return this.exchange.enqueue(decline(request, reason, this.exchange.signer));
  }
  #respond(action, request, input) {
    const c = request.context,
      x = this.exchange;
    requireThat(c.action === action, 'INVALID_CONTEXT');
    x.store.directory.authenticate(request);
    const issue = (data) =>
      sign(
        {
          ...data,
          type: action === 'report' ? data.type : types[action],
          id: data.id ?? uid(),
          issuer: x.store.id,
          activityId: c.activityId,
          issuedAt: new Date().toISOString(),
          ...(request.message.assurance ? { periodId: c.transactionId, basis: basis(request.message.assurance) } : {}),
        },
        x.signer,
      );
    const output = action === 'register' ? input.map(issue) : issue(input);
    return x.enqueue(callback(request, { [fields[action]]: output }, x.signer));
  }
  respondToRegistration(request, results) {
    return this.#respond('register', request, results);
  }
  respondToMonitoring(request, result) {
    return this.#respond('monitor', request, result);
  }
  respondToReport(request, result) {
    return this.#respond('report', request, result);
  }
  respondToVerification(request, result) {
    return this.#respond('verify', request, result);
  }
  respondToAttestation(request, result) {
    return this.#respond('attest', request, result);
  }
}
