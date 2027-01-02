import { randomUUID } from 'node:crypto';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import schema from './schema.json' with { type: 'json' };
import { sign, verify, digest, canonicalize } from './proof.js';
export { sign, verify, digest, canonicalize, keypair, hash } from './proof.js';

export const version = '0.1.0';
export const mediaType = `application/vnd.open-dmrv+json;version=${version}`;
export const actions = Object.freeze(schema.$defs.Envelope.oneOf.map((t) => t.$ref.split('/').at(-1)));
const ajv = formats(
  new Ajv({ strict: true, allowUnionTypes: true, ownProperties: true, validateFormats: true }),
).addSchema(schema);
export class ProtocolError extends Error {
  constructor(code, message, pointer = '') {
    super(message);
    this.code = code;
    this.pointer = pointer;
  }
}
export function validate(name, value) {
  if (!Object.hasOwn(schema.$defs, name)) throw new TypeError('Unknown schema: ' + name);
  const check = ajv.getSchema(`${schema.$id}#/$defs/${name}`);
  if (!check(value)) {
    const { instancePath, message } = check.errors[0];
    throw new ProtocolError('SCHEMA_INVALID', `${name} ${instancePath}: ${message}`, instancePath);
  }
  return value;
}
export function validateEnvelope(packet, expectedAction = packet?.context?.action) {
  const c = packet?.context;
  if (!actions.includes(expectedAction) || expectedAction !== c?.action)
    throw new ProtocolError('INVALID_CONTEXT', 'Wrong action');
  const prefix =
    c.profile === 'assurance-v1'
      ? 'Assurance'
      : c.profile === 'core'
        ? 'Core'
        : c.profile === 'oncm-pilot'
          ? 'Pilot'
          : c.profile === 'oncm-registration' && ['register', 'on_register'].includes(expectedAction)
            ? 'Registry'
            : null;
  if (!prefix) throw new ProtocolError('PROFILE_NOT_SUPPORTED', 'Unknown profile for action');
  validate(`${prefix}_${expectedAction}`, packet);
  if (packet.proof.challenge !== c.messageId || c.correlationId === c.messageId)
    throw new ProtocolError('INVALID_CONTEXT', 'Invalid message binding');
  return packet;
}
export function verifyEnvelope(packet, trust, action) {
  validateEnvelope(packet, action);
  if (!verify(packet, { ...trust, purpose: 'authentication', challenge: packet.context.messageId }))
    throw new ProtocolError('INVALID_SIGNATURE', 'Envelope proof failed');
  return packet;
}
export function assertReply(request, reply) {
  validateEnvelope(request);
  const a = request.context;
  validateEnvelope(reply, `on_${a.action}`);
  const b = reply.context;
  if (
    a.messageId !== b.correlationId ||
    ['transactionId', 'activityId', 'profile', 'domain', 'subjects'].some((k) => digest(a[k]) !== digest(b[k])) ||
    digest(a.receiver) !== digest(b.sender) ||
    digest(a.sender) !== digest(b.receiver)
  )
    throw new ProtocolError('UNEXPECTED_CALLBACK', 'Request and callback do not match');
  return reply;
}
export function envelope(context, message, signer) {
  const c = {
    protocol: 'org.open-dmrv',
    version,
    profile: 'core',
    messageId: `urn:uuid:${randomUUID()}`,
    timestamp: new Date().toISOString(),
    ...context,
  };
  return validateEnvelope(
    sign({ context: c, message }, { ...signer, purpose: 'authentication', challenge: c.messageId }),
  );
}
export function callback(request, message, signer) {
  validateEnvelope(request);
  const { action, messageId, callbackUri, timestamp, sender, receiver, ...scope } = request.context;
  const packet = envelope(
    { ...scope, action: `on_${action}`, correlationId: messageId, sender: receiver, receiver: sender },
    { completedAt: new Date().toISOString(), status: 'completed', ...message },
    signer,
  );
  return assertReply(request, packet);
}
// Persist this receipt and the accepted packet atomically before responding.
export function acknowledge(packet, signer) {
  const { context: c } = validateEnvelope(packet);
  return validate(
    'Ack',
    sign(
      {
        ack: { status: 'ACK' },
        messageId: c.messageId,
        digest: digest(packet),
        receivedAt: new Date().toISOString(),
        receiver: c.receiver.partyId,
      },
      { ...signer, purpose: 'assertionMethod', challenge: undefined },
    ),
  );
}
// Callers supply a trusted endpoint and pinned recipient. Never follow a packet's URI blindly.
export async function send(endpoint, packet, trust, { token, timeoutMs = 15000, allowLoopback = false } = {}) {
  const url = new URL(endpoint);
  const { context: c } = validateEnvelope(packet);
  if (
    (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !url.pathname.endsWith('/' + c.action)
  )
    throw new TypeError('Untrusted transport or wrong endpoint');
  const response = await fetch(url, {
    method: 'POST',
    body: canonicalize(packet),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': mediaType,
      'Idempotency-Key': c.messageId,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > 65536) throw new ProtocolError('PAYLOAD_TOO_LARGE', 'Receipt exceeds 64 KiB');
    chunks.push(chunk);
  }
  const reply = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (!response.ok) {
    const { error } = validate('Nack', reply);
    throw new ProtocolError(error.code, error.message, error.pointer);
  }
  validate('Ack', reply);
  if (
    response.status !== (c.action.startsWith('on_') ? 200 : 202) ||
    reply.messageId !== c.messageId ||
    reply.receiver !== c.receiver.partyId ||
    reply.digest !== digest(packet) ||
    !verify(reply, trust)
  )
    throw new ProtocolError('INVALID_SIGNATURE', 'Untrusted ACK or wrong receipt binding');
  return reply;
}
