// Single source for the JSON Schema bundle, both SDKs and the OpenAPI document.
export const version = '0.1.0';
export const media = `application/vnd.open-dmrv+json;version=${version}`;
export const verbs = ['register', 'monitor', 'report', 'verify', 'attest'];
export const actions = verbs.flatMap((v) => [v, `on_${v}`]);
export const resources = {
  registrations: 'RegistrationResult',
  'evidence-manifests': 'EvidenceManifest',
  claims: 'Claim',
  reports: 'PeriodReport',
  'verification-results': 'VerificationResult',
  attestations: 'Attestation',
  status: 'Status',
};
export const errors = {
  SCHEMA_INVALID: 400,
  CALLBACK_URI_INVALID: 400,
  INVALID_CONTEXT: 400,
  INVALID_SIGNATURE: 401,
  TOKEN_INVALID: 401,
  TOKEN_EXPIRED: 401,
  EXPIRED_KEY: 401,
  REVOKED_KEY: 401,
  ACCESS_DENIED: 403,
  ACCESS_GRANT_EXPIRED: 403,
  ACCESS_SCOPE_INSUFFICIENT: 403,
  UNAUTHORISED_ROLE: 403,
  INDEPENDENCE_REQUIREMENT_FAILED: 403,
  OBJECT_NOT_FOUND: 404,
  NOT_SUPPORTED: 404,
  CONFLICTING_MESSAGE: 409,
  CONFLICTING_REVISION: 409,
  UNEXPECTED_CALLBACK: 409,
  RESOURCE_WITHDRAWN: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PROFILE_NOT_SUPPORTED: 422,
  DIGEST_MISMATCH: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  CALLBACK_DELIVERY_FAILED: 502,
  EVIDENCE_UNAVAILABLE: 503,
  PROCESSING_TIMEOUT: 504,
};

const text = { type: 'string', minLength: 1 };
const id = { ...text, maxLength: 512, pattern: '^\\S+$' };
const uri = { ...id, format: 'uri' };
const uuid = { ...id, pattern: '^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
const timestamp = { type: 'string', format: 'date-time', pattern: 'Z$' };
const digest = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' };
const endpoint = { ...uri, pattern: '^https://[^/?#@\\s]+(?:/[^?#\\s]*)?$' };
const local = { ...uri, pattern: '^http://127\\.0\\.0\\.1:[0-9]{1,5}(?:/[^?#\\s]*)?$' };
const integer = { type: 'integer', minimum: 0 };
const anyObject = { type: 'object' };
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const list = (items, minItems = 1) => ({ type: 'array', items, minItems });
const unique = (items) => ({ ...list(items), uniqueItems: true });
const choices = (...values) => ({ type: 'string', enum: values });
const constant = (value) => ({ const: value });
// Required and optional keys are kept separate. Only designated extension points are open.
const object = (required, optional = {}, open = false) => ({
  type: 'object',
  required: Object.keys(required),
  properties: { ...required, ...optional },
  additionalProperties: open,
});
const party = object({ partyId: id, agentId: id, role: id });
const method = object({ id: uri, version: id });
const proof = (purpose, challenge = false) =>
  object(
    {
      type: constant('DataIntegrityProof'),
      cryptosuite: constant('ecdsa-jcs-2019'),
      created: timestamp,
      verificationMethod: uri,
      proofPurpose: constant(purpose),
      domain: id,
      proofValue: { type: 'string', pattern: '^z[1-9A-HJ-NP-Za-km-z]{64,88}$' },
      ...(challenge ? { challenge: uuid } : {}),
    },
    { '@context': {} },
  );
const signed = (type, required, optional = {}, open = true) => ({
  ...object(
    {
      id: uri,
      type: constant(type),
      issuer: id,
      issuedAt: timestamp,
      activityId: uri,
      proof: ref('RecordProof'),
      ...required,
    },
    { revisionOf: uri, supersedes: digest, revisionReason: text, ...optional },
    open,
  ),
  dependentRequired: {
    revisionOf: ['supersedes', 'revisionReason'],
    supersedes: ['revisionOf'],
    revisionReason: ['revisionOf'],
  },
});
const periodBounds = object({ start: { type: 'string', format: 'date' }, end: { type: 'string', format: 'date' } });
const outcome = choices(
  'verified',
  'verified_with_qualifications',
  'changes_requested',
  'rejected',
  'unable_to_verify',
);
const decision = choices('endorsed', 'endorsed_with_qualifications', 'declined');
const receipt = object({
  ack: object({ status: constant('ACK') }),
  messageId: uuid,
  digest,
  receivedAt: timestamp,
  receiver: id,
  proof: ref('RecordProof'),
});
const reference = ref('Reference');
const asset = object(
  {
    id: uri,
    name: text,
    mediaType: text,
    custodian: id,
    sizeBytes: integer,
    digest,
    accessService: { anyOf: [endpoint, constant('/evidence/access-grants')] },
  },
  { roles: unique(id), license: uri, accessPolicy: uri },
);
const assessment = object({ claim: reference, code: id, unit: id, verified: { type: ['number', 'null'], minimum: 0 } });
const commonStatus = {
  objectId: uri,
  objectType: id,
  issuer: id,
  status: choices('active', 'superseded', 'suspended', 'revoked', 'expired', 'withdrawn'),
  effectiveFrom: timestamp,
  proof: ref('RecordProof'),
};
const evidenceRow = object(
  { sequence: { type: 'integer', minimum: 1 }, entryHash: digest, previousHash: { anyOf: [digest, { type: 'null' }] } },
  {},
  true,
);
const roles = object(Object.fromEntries(verbs.map((v) => [v, id])));
const revision = { type: 'integer', minimum: 1 };
const periodFields = (action) => ({ action: constant(action), periodId: uri, planDigest: digest, version: revision });
const pilotRecord = (base, action, fields) => ({
  allOf: [ref(base), object({ ...periodFields(action), ...fields }, {}, true)],
});
export const defs = {
  MessageId: uuid,
  Reference: object({ id: uri, digest }),
  Method: method,
  AssetReference: asset,
  EnvelopeProof: proof('authentication', true),
  RecordProof: proof('assertionMethod'),
  Error: object(
    { code: choices(...Object.keys(errors)), message: text },
    { pointer: { type: 'string', pattern: '^(?:/.*)?$' }, retryAfterSeconds: integer },
  ),
  Ack: receipt,
  Nack: object({ ack: object({ status: constant('NACK') }), error: ref('Error') }),
  Status: object(commonStatus, { effectiveUntil: timestamp, supersededBy: uri, revokedAt: timestamp, reason: text }),
  Capabilities: object({
    protocol: constant('org.open-dmrv'),
    version: constant(version),
    partyId: id,
    agentId: id,
    profiles: unique(id),
    actions: list(choices(...actions), 0),
    baseUrl: { anyOf: [endpoint, local] },
    mediaType: constant(media),
    retentionDays: { type: 'integer', minimum: 1 },
    verificationMethods: unique(uri),
    issuedAt: timestamp,
    proof: ref('RecordProof'),
  }),
  RegistrationResult: signed('RegistrationResult', {
    objectId: uri,
    status: choices('accepted', 'accepted_with_conditions', 'rejected'),
  }),
  EvidenceManifest: signed('EvidenceManifest', {
    registration: reference,
    subjects: unique(id),
    temporal: periodBounds,
    assets: list(ref('AssetReference')),
    limitations: list(text, 0),
  }),
  Claim: signed('Claim', {
    type: { ...unique(id), contains: constant('Claim') },
    subject: object({ type: id, ids: unique(id) }),
    temporal: periodBounds,
    methodologyReference: method,
    statement: object({ predicate: uri, object: anyObject }),
    evidence: unique(reference),
    limitations: list(text, 0),
  }),
  DeveloperDeclaration: object({
    id: uri,
    type: constant('DeveloperDeclaration'),
    issuer: id,
    periodId: uri,
    report: reference,
    issuedAt: timestamp,
    statement: text,
    proof: ref('RecordProof'),
  }),
  PeriodReport: signed('PeriodReport', {
    ...periodFields('report'),
    reportId: id,
    claims: list(ref('PilotClaim')),
    previousPeriod: { anyOf: [reference, { type: 'null' }] },
    qc: object({
      id: uri,
      runAt: timestamp,
      evidenceRoot: digest,
      result: object(
        {
          blocking: constant(false),
          score: { type: 'integer', minimum: 0, maximum: 100 },
          findings: list(anyObject, 0),
        },
        {},
        true,
      ),
    }),
  }),
  VerificationResult: signed('VerificationResult', {
    claim: reference,
    procedure: text,
    independentOf: unique(id),
    verificationScope: unique(id),
    outcome,
    findings: list(
      object(
        { code: id, message: text, severity: choices('information', 'qualification', 'error') },
        { pointer: text },
      ),
      0,
    ),
  }),
  PeriodVerification: signed('VerificationResult', {
    ...periodFields('verify'),
    report: reference,
    procedure: text,
    independentOf: unique(id),
    outcome: choices('verified_with_qualifications', 'changes_requested', 'rejected'),
    comment: text,
    assessments: list(assessment),
    developerSignature: ref('DeveloperDeclaration'),
  }),
  Attestation: signed('Attestation', { claim: reference, verificationResult: reference, decision, scope: text }),
  PeriodAttestation: signed('Attestation', {
    ...periodFields('attest'),
    report: reference,
    claims: unique(reference),
    verificationResult: reference,
    manifest: reference,
    decision: constant('endorsed_with_qualifications'),
    scope: text,
    quantities: list(assessment),
    evidenceRoot: digest,
    entriesFrozen: integer,
    qualifications: text,
  }),
  AccessRequest: object({
    type: constant('AccessRequest'),
    id: uuid,
    requester: id,
    assetId: uri,
    periodId: uri,
    purpose: id,
    proof: ref('EnvelopeProof'),
  }),
  AccessGrant: object({
    id: uri,
    type: constant('AccessGrant'),
    requester: id,
    assetId: uri,
    periodId: uri,
    purpose: id,
    expires: { type: 'integer', minimum: 1, description: 'Expiry in Unix milliseconds.' },
    expectedDigest: digest,
    proof: proof('capabilityDelegation'),
  }),
  PilotClaim: {
    allOf: [ref('Claim'), object({ profile: id, version: revision, periodId: uri, planDigest: digest }, {}, true)],
  },
  PilotRegistration: pilotRecord('RegistrationResult', 'register', {
    status: constant('accepted'),
    participants: roles,
    authorisations: unique(reference),
  }),
  PilotManifest: pilotRecord('EvidenceManifest', 'monitor', {
    asset,
    root: digest,
    activeFrom: integer,
    entries: list(evidenceRow),
    scenes: list(anyObject),
  }),
  SubjectAuthorisation: signed('SubjectAuthorisation', {
    ...periodFields('consent'),
    subjects: unique(id),
    purpose: text,
    ...periodBounds.properties,
  }),
  PilotPeriod: object({
    id: uri,
    projectId: uri,
    createdAt: timestamp,
    previous: { anyOf: [reference, { type: 'null' }] },
    plan: object(
      {
        name: text,
        start: { type: 'string', format: 'date' },
        end: { type: 'string', format: 'date' },
        sites: list(object({ id, controller: id }, {}, true)),
        developer: id,
        roles,
        profiles: unique(id),
        methods: list(object({ code: id, version: id, unit: id }, {}, true)),
        cadence: constant('monthly'),
        creditStart: { type: 'string', format: 'date' },
        creditEnd: { type: 'string', format: 'date' },
        buffer: { type: 'number', minimum: 0, maximum: 100 },
        timezone: id,
        qualityProfile: id,
      },
      {},
      true,
    ),
    records: list(
      {
        oneOf: [
          'SubjectAuthorisation',
          'PilotRegistration',
          'PilotManifest',
          'PeriodReport',
          'PeriodVerification',
          'PeriodAttestation',
        ].map(ref),
      },
      0,
    ),
  }),
};

const requests = {
  register: { registrations: list(object({ kind: id, object: object({ id: uri }, {}, true) })) },
  monitor: {
    registration: reference,
    observationRequest: object({ phenomena: unique(id), temporal: periodBounds, spatial: anyObject }),
  },
  report: { evidence: unique(reference), methodologies: unique(method), claimTypes: unique(id) },
  verify: { claim: reference, verificationScope: unique(id) },
  attest: { claim: reference, verificationResult: reference },
};
const results = {
  register: { registrationResults: list(ref('RegistrationResult')) },
  monitor: { evidenceManifest: ref('EvidenceManifest') },
  report: { claim: ref('Claim') },
  verify: { verificationResult: ref('VerificationResult') },
  attest: { attestation: ref('Attestation') },
};
const pilotResults = {
  register: { registrationResults: { ...list(ref('PilotRegistration')), maxItems: 1 } },
  monitor: { evidenceManifest: ref('PilotManifest') },
  report: { periodReport: ref('PeriodReport') },
  verify: { verificationResult: ref('PeriodVerification') },
  attest: { attestation: ref('PeriodAttestation') },
};
const pilotRequests = {
  ...requests,
  verify: { report: reference, declaration: ref('DeveloperDeclaration') },
  attest: { report: reference, verificationResult: reference },
};
for (const action of actions) {
  const verb = action.replace(/^on_/, ''),
    callback = action !== verb;
  const variants = [];
  for (const pilot of [false, true]) {
    const name = `${pilot ? 'Pilot' : 'Core'}_${action}`;
    const context = object({
      protocol: constant('org.open-dmrv'),
      version: constant(version),
      profile: constant(pilot ? 'oncm-pilot' : 'core'),
      domain: pilot ? constant('carbon:pilot') : id,
      action: constant(action),
      messageId: uuid,
      transactionId: uuid,
      timestamp,
      activityId: uri,
      subjects: unique(id),
      sender: party,
      receiver: party,
      ...(callback ? { correlationId: uuid } : { callbackUri: pilot ? { anyOf: [endpoint, local] } : endpoint }),
    });
    const input = pilot ? { ...pilotRequests[verb], period: ref('PilotPeriod') } : requests[verb];
    const output = pilot ? pilotResults[verb] : results[verb];
    const message = callback
      ? {
          oneOf: [
            object({ status: constant('completed'), completedAt: timestamp, ...output }),
            object({ status: constant('failed'), completedAt: timestamp, error: ref('Error') }),
          ],
        }
      : object(input);
    defs[name] = object({ context, message, proof: ref('EnvelopeProof') });
    variants.push(ref(name));
  }
  defs[action] = { oneOf: variants };
}
defs.Envelope = { oneOf: actions.map(ref) };
export const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `urn:open-dmrv:schema:${version}`,
  title: `Open dMRV ${version} signed action or callback`,
  $ref: '#/$defs/Envelope',
  $defs: defs,
};
