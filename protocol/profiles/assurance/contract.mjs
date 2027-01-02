import { actions } from '../../v0.1.0/contract.mjs';

const ref = (name) => ({ $ref: `#/$defs/${name}` });
const object = (fields, extra = {}) => ({
  type: 'object',
  properties: { ...fields, ...extra },
  required: Object.keys(fields),
  additionalProperties: false,
});
const id = { type: 'string', minLength: 1, maxLength: 512, pattern: '^\\S+$' };
const uri = { ...id, format: 'uri' };
const iso = { type: 'string', format: 'date-time', pattern: 'Z$' };
const list = (items) => ({ type: 'array', items, minItems: 1, maxItems: 128, uniqueItems: true });
const base = {
  id: uri,
  issuer: id,
  issuedAt: iso,
  activityId: uri,
  periodId: ref('MessageId'),
  proof: ref('RecordProof'),
};
export const modes = ['embedded', 'hybrid', 'referenced'];
export function assurance(schema) {
  const out = structuredClone(schema),
    d = out.$defs;
  const kinds = [
    'Activity',
    'Participation',
    'RegistrationResult',
    'EvidenceManifest',
    'Claim',
    'DeveloperDeclaration',
    'VerificationResult',
    'Attestation',
  ];
  d.Activity = object({
    ...base,
    type: { const: 'Activity' },
    name: { type: 'string', minLength: 1, maxLength: 160 },
    scope: object({
      namespace: id,
      subjects: list(id),
      profiles: list(id),
      start: { type: 'string', format: 'date' },
      end: { type: 'string', format: 'date' },
    }),
    controllers: { type: 'array', items: id, minItems: 1, maxItems: 128 },
  });
  d.Participation = object({
    ...base,
    type: { const: 'Participation' },
    subject: id,
    activity: ref('Reference'),
    expiresAt: iso,
  });
  const outputs = {
    registrationResults: 'RegistrationResult',
    evidenceManifest: 'EvidenceManifest',
    claim: 'Claim',
    verificationResult: 'VerificationResult',
    attestation: 'Attestation',
  };
  for (const kind of Object.values(outputs)) {
    d['Bound' + kind] = {
      allOf: [
        ref(kind),
        {
          type: 'object',
          required: ['periodId', 'basis'],
          properties: {
            periodId: ref('MessageId'),
            basis: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
          },
        },
      ],
    };
  }
  d.AssuranceRecord = {
    oneOf: kinds.map((kind) => ref(Object.values(outputs).includes(kind) ? 'Bound' + kind : kind)),
  };
  d.BundleEntry = object(
    { kind: { enum: kinds }, issuer: id, reference: ref('Reference') },
    { record: ref('AssuranceRecord') },
  );
  d.AssuranceBundle = object({
    type: { const: 'AssuranceBundle' },
    mode: { enum: modes },
    entries: { type: 'array', items: ref('BundleEntry'), minItems: 2, maxItems: 135 },
  });
  d.AssuranceBundle.allOf = ['embedded', 'referenced'].map((mode) => ({
    if: { properties: { mode: { const: mode } } },
    then: {
      properties: {
        entries: {
          type: 'array',
          items:
            mode === 'embedded'
              ? { type: 'object', properties: { record: true }, required: ['record'] }
              : { type: 'object', properties: { record: false } },
        },
      },
    },
  }));
  for (const action of actions) {
    const name = 'Assurance_' + action;
    const op = (d[name] = structuredClone(d['Core_' + action]));
    op.properties.context.properties.profile = { const: 'assurance-v1' };
    if (!action.startsWith('on_')) {
      op.properties.message.properties.assurance = ref('AssuranceBundle');
      op.properties.message.required.push('assurance');
      if (action === 'register') op.properties.message.properties.registrations.maxItems = 1;
    } else {
      const fields = op.properties.message.oneOf[0].properties;
      for (const [field, kind] of Object.entries(outputs)) {
        if (!fields[field]) continue;
        const result = ref('Bound' + kind);
        if (field === 'registrationResults') Object.assign(fields[field], { items: result, maxItems: 1 });
        else fields[field] = result;
      }
    }
    d[action].oneOf.push(ref(name));
  }
  return out;
}
