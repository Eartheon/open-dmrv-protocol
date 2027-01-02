// Deployment contract over the stable core action binding.
import { schema, actions, verbs, media, version as wire } from '../v0.1.0/contract.mjs';

export const release = '0.3.0';
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const id = { type: 'string', pattern: '^[^\\s\\x00-\\x1f]+$', maxLength: 512 };
const uri = { ...id, format: 'uri' };
const time = { type: 'integer', minimum: 0, maximum: 8640000000000000 };
const hash = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
const scope = { assetId: uri, periodId: uri, subject: id, expectedDigest: hash };
const access = { requester: id, role: { enum: ['report', 'verify', 'attest'] }, purpose: id, custodian: id };
const revision = { type: 'integer', minimum: 1, maximum: 9007199254740991 };
const role = { enum: ['implement', ...verbs, 'controller', 'custodian', 'coordinator'] };
const list = (items, maxItems = 64, minItems = 1) => ({ type: 'array', items, minItems, maxItems, uniqueItems: true });
const obj = (fields, optional = {}) => ({
  type: 'object',
  required: Object.keys(fields),
  properties: { ...fields, ...optional },
  additionalProperties: false,
});
const network = {
  Endpoint: obj(
    {
      partyId: id,
      agentId: id,
      organizationId: id,
      baseUrl: { type: 'string', maxLength: 300, pattern: '^https://[a-z0-9.-]+(:[0-9]{1,5})?$' },
      roles: list(role),
      actions: list({ enum: actions }, 10, 0),
      profiles: list({ const: 'core' }),
    },
    { tlsFingerprint: hash },
  ),
  NetworkConfig: obj({
    release: { const: release },
    version: { const: wire },
    mediaType: { const: media },
    domain: id,
    proofDomain: id,
    participants: list(ref('Endpoint'), 1000),
    authorities: list(obj({ namespace: id, coordinator: id }), 1000, 0),
  }),
  Credential: obj(
    {
      partyId: id,
      verificationMethod: uri,
      publicKey: { type: 'string', minLength: 80, maxLength: 1024 },
      roles: list(role),
      validFrom: time,
      validUntil: time,
      mandateId: uri,
    },
    { revokedAt: time, delegateId: id },
  ),
  TrustDirectory: obj({
    type: { const: 'TrustDirectory' },
    issuer: id,
    serial: { type: 'integer', minimum: 1, maximum: 9007199254740991 },
    issuedAt: time,
    expiresAt: time,
    config: ref('NetworkConfig'),
    keys: list(ref('Credential'), 5000),
    proof: ref('RecordProof'),
  }),
  AssetPolicy: obj({ ...scope, controller: id, deleteAfter: time }),
  Consent: obj({
    type: { const: 'Consent' },
    ...scope,
    ...access,
    issuer: id,
    revision,
    decision: { enum: ['grant', 'withdraw'] },
    expiresAt: time,
    proof: ref('RecordProof'),
  }),
  EvidenceRequest: obj({
    type: { const: 'EvidenceRequest' },
    id: ref('MessageId'),
    ...scope,
    ...access,
    proof: ref('EnvelopeProof'),
  }),
  EvidenceGrant: obj({
    type: { const: 'EvidenceGrant' },
    id: ref('MessageId'),
    ...scope,
    ...access,
    requestDigest: hash,
    consentDigest: hash,
    expiresAt: time,
    proof: schema.$defs.AccessGrant.properties.proof,
  }),
  ClaimScope: obj({
    namespace: id,
    subjects: list(id, 128),
    profiles: list(id, 32),
    start: { type: 'string', format: 'date' },
    end: { type: 'string', format: 'date' },
  }),
  ReservationRequest: obj(
    {
      type: { const: 'ReservationRequest' },
      id: ref('MessageId'),
      issuer: id,
      coordinator: id,
      applicationDigest: hash,
      scope: ref('ClaimScope'),
      operation: { enum: ['reserve', 'confirm', 'release'] },
      proof: ref('RecordProof'),
    },
    { previous: ref('MessageId') },
  ),
  Reservation: obj({
    type: { const: 'Reservation' },
    issuer: id,
    id: ref('MessageId'),
    requestDigest: hash,
    decision: { enum: ['reserved', 'conflict', 'active', 'released', 'inactive'] },
    proof: ref('RecordProof'),
  }),
};

export const bundle = {
  $schema: schema.$schema,
  $id: `urn:open-dmrv:network:${release}`,
  title: 'Open dMRV participant network',
  $ref: '#/$defs/Envelope',
  $defs: { ...structuredClone(schema.$defs), ...network },
};
for (const action of actions) bundle.$defs[action] = { oneOf: [ref(`Core_${action}`)] };
bundle.$defs.Capabilities.properties.baseUrl = network.Endpoint.properties.baseUrl;
Object.assign(bundle.$defs.RegistrationResult.properties, {
  reservationRequest: ref('ReservationRequest'),
  reservation: ref('Reservation'),
});
bundle.$defs.RegistrationResult.dependentRequired.reservationRequest = ['reservation'];
bundle.$defs.RegistrationResult.dependentRequired.reservation = ['reservationRequest'];

export function networkApi(api) {
  const schemas = JSON.parse(JSON.stringify(bundle.$defs).replaceAll('#/$defs/', '#/components/schemas/'));
  const paths = structuredClone(api.paths);
  const body = (name) => ({ content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } } });
  function post(path, input, status, output) {
    const responses = structuredClone(api.paths['/evidence/access-grants'].post.responses);
    delete responses['201'];
    responses[status] = {
      description: 'Success',
      ...(output === 'bytes'
        ? { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }
        : body(output)),
    };
    paths[path] = {
      post: { operationId: `network${input}`, requestBody: { required: true, ...body(input) }, responses },
    };
  }
  post('/evidence/consents', 'Consent', 200, 'Consent');
  post('/evidence/access-grants', 'EvidenceRequest', 201, 'EvidenceGrant');
  post('/evidence/read', 'EvidenceGrant', 200, 'bytes');
  post('/scope/reservations', 'ReservationRequest', 200, 'Reservation');
  return {
    ...api,
    paths,
    info: {
      title: 'Open dMRV participant network',
      version: release,
      description: `Core action media version ${wire}.`,
    },
    components: { ...api.components, schemas: { ...api.components.schemas, ...schemas } },
  };
}
