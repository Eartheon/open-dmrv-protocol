// Refresh intentionally: creates a new chain of signatures and retains public keys only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { keypair, sign, envelope, callback, digest, hash, validate, version, mediaType } from '@open-dmrv/sdk';
import { verbs } from '../protocol/v0.1.0/contract.mjs';

const dir = `protocol/v${version}/examples`;
mkdirSync(dir, { recursive: true });
const write = (name, data) => writeFileSync(`${dir}/${name}.json`, JSON.stringify(data, null, 2) + '\n');
const uuid = () => `urn:uuid:${randomUUID()}`;
const now = () => new Date().toISOString();
const domain = 'network.example';
const parties = Object.fromEntries(
  ['implement', ...verbs].map((role) => {
    const base = `https://${role}.example`;
    const { privateKey, publicKey } = keypair();
    const verificationMethod = `${base}/keys/1`;
    return [
      role,
      {
        base,
        identity: { role, partyId: `${base}/party`, agentId: `${base}/agent` },
        signer: { domain, privateKey, verificationMethod },
        trust: { domain, publicKey, verificationMethod },
      },
    ];
  }),
);
write('trust', Object.fromEntries(Object.entries(parties).map(([role, p]) => [role, p.trust])));
const activityId = uuid(),
  transactionId = uuid(),
  subjects = ['https://farm.example/parcels/42'];
const temporal = { start: '2025-01-01', end: '2025-03-31' };
const methodologyReference = { id: 'https://profiles.example/observed-temperature', version: '1.0' };
const ref = (doc) => ({ id: doc.id, digest: digest(doc) });
const outputs = {};
function receipt(packet, receiver) {
  return validate(
    'Ack',
    sign(
      {
        ack: { status: 'ACK' },
        messageId: packet.context.messageId,
        receiver: receiver.identity.partyId,
        receivedAt: now(),
        digest: digest(packet),
      },
      receiver.signer,
    ),
  );
}
function exchange(action, message, name, type, fields) {
  const sender = parties.implement,
    receiver = parties[action];
  const request = envelope(
    {
      domain: 'agriculture',
      transactionId,
      activityId,
      subjects,
      action,
      sender: sender.identity,
      receiver: receiver.identity,
      callbackUri: `${sender.base}/on_${action}`,
    },
    message,
    sender.signer,
  );
  const ack = receipt(request, receiver);
  const record = sign(
    { id: uuid(), activityId, issuer: receiver.identity.partyId, issuedAt: now(), type, ...fields },
    receiver.signer,
  );
  const reply = callback(request, { [name]: action === 'register' ? [record] : record }, receiver.signer);
  write(action, request);
  write(`on_${action}`, reply);
  outputs[action] = ack;
  outputs[`on_${action}`] = receipt(reply, sender);
  return record;
}
const registration = exchange(
  'register',
  { registrations: [{ kind: 'Activity', object: { id: activityId, subjects } }] },
  'registrationResults',
  'RegistrationResult',
  { objectId: activityId, status: 'accepted' },
);
const data = 'parcel,date,temperature_c\n42,2025-03-12,26.5\n';
writeFileSync(`${dir}/reading.csv`, data);
const asset = {
  id: uuid(),
  name: 'reading.csv',
  mediaType: 'text/csv',
  custodian: parties.monitor.identity.partyId,
  sizeBytes: Buffer.byteLength(data),
  digest: 'sha256:' + hash(data).toString('hex'),
  accessService: 'https://monitor.example/evidence/access-grants',
};
const manifest = exchange(
  'monitor',
  {
    registration: ref(registration),
    observationRequest: {
      temporal,
      spatial: { crs: 'OGC:CRS84', bbox: [79.08, 10.77, 79.09, 10.78] },
      phenomena: ['temperature'],
    },
  },
  'evidenceManifest',
  'EvidenceManifest',
  { registration: ref(registration), subjects, temporal, assets: [asset], limitations: ['One synthetic observation.'] },
);
const claim = exchange(
  'report',
  { evidence: [ref(manifest)], methodologies: [methodologyReference], claimTypes: ['ObservationClaim'] },
  'claim',
  ['Claim', 'ObservationClaim'],
  {
    subject: { type: 'ParcelGroup', ids: subjects },
    temporal,
    methodologyReference,
    statement: {
      predicate: 'https://profiles.example/temperature',
      object: { value: 26.5, unit: 'Cel', observed: '2025-03-12' },
    },
    evidence: [ref(manifest)],
    limitations: manifest.limitations,
  },
);
const verificationScope = ['authenticity', 'evidenceIntegrity'];
const review = exchange(
  'verify',
  { claim: ref(claim), verificationScope },
  'verificationResult',
  'VerificationResult',
  {
    claim: ref(claim),
    verificationScope,
    procedure: 'https://verify.example/procedures/1',
    independentOf: ['implement', 'monitor', 'report'].map((k) => parties[k].identity.partyId),
    outcome: 'verified_with_qualifications',
    findings: [{ code: 'SYNTHETIC', severity: 'qualification', message: 'Synthetic demonstration only.' }],
  },
);
const attestation = exchange(
  'attest',
  { claim: ref(claim), verificationResult: ref(review) },
  'attestation',
  'Attestation',
  {
    claim: ref(claim),
    verificationResult: ref(review),
    decision: 'endorsed_with_qualifications',
    scope: 'Synthetic demonstration only.',
  },
);
write('receipts', outputs);
write(
  'status',
  validate(
    'Status',
    sign(
      {
        objectId: attestation.id,
        objectType: 'Attestation',
        issuer: attestation.issuer,
        effectiveFrom: attestation.issuedAt,
        status: 'active',
      },
      parties.attest.signer,
    ),
  ),
);
write(
  'capabilities',
  validate(
    'Capabilities',
    sign(
      {
        protocol: 'org.open-dmrv',
        version,
        partyId: parties.monitor.identity.partyId,
        agentId: parties.monitor.identity.agentId,
        baseUrl: parties.monitor.base,
        actions: ['monitor'],
        profiles: ['core'],
        verificationMethods: [parties.monitor.signer.verificationMethod],
        retentionDays: 365,
        mediaType,
        issuedAt: now(),
      },
      parties.monitor.signer,
    ),
  ),
);
const requestId = uuid();
const scope = {
  requester: parties.verify.identity.partyId,
  assetId: asset.id,
  periodId: transactionId,
  purpose: 'independent-verification',
};
write(
  'access-request',
  validate(
    'AccessRequest',
    sign(
      { id: requestId, type: 'AccessRequest', ...scope },
      { ...parties.verify.signer, purpose: 'authentication', challenge: requestId },
    ),
  ),
);
write(
  'access-grant',
  validate(
    'AccessGrant',
    sign(
      { id: uuid(), type: 'AccessGrant', ...scope, expires: Date.now() + 120000, expectedDigest: asset.digest },
      { ...parties.monitor.signer, purpose: 'capabilityDelegation' },
    ),
  ),
);
write(
  'nack',
  validate('Nack', {
    ack: { status: 'NACK' },
    error: { code: 'SCHEMA_INVALID', message: 'Missing receiver.', pointer: '/context/receiver' },
  }),
);
