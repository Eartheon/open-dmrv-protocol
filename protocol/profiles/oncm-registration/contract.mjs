// Optional registration-only profile. Preserve the published v0.1.0 definitions.
export function withRegistration(base) {
  const schema = structuredClone(base);
  schema.$id += ':oncm-registration';
  const defs = schema.$defs;
  const ref = (name) => ({ $ref: `#/$defs/${name}` });
  const text = { type: 'string', minLength: 1 };
  const boolean = { type: 'boolean' };
  const date = { type: 'string', format: 'date' };
  const list = (items, minItems = 0) => ({ type: 'array', items, minItems });
  const record = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
  const scope = {
    type: 'object',
    required: ['site', 'profile'],
    properties: { site: text, profile: text },
    additionalProperties: false,
  };
  const strings = { ...list(text, 1), uniqueItems: true };
  const key = { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,63}$' };
  const rules = record({
    minimumMonths: { type: 'integer', minimum: 1, maximum: 36 },
    minimumHa: { type: 'number', exclusiveMinimum: 0, maximum: 100000 },
    allowRetrospective: boolean,
    allowMultiple: boolean,
    jurisdiction: text,
    profiles: strings,
    verifiers: strings,
  });
  defs.RegistryPolicy = record({
    id: { type: 'string', format: 'uri' },
    type: { const: 'RegistryPolicy' },
    issuer: text,
    version: text,
    revision: { type: 'integer', minimum: 1 },
    issuedAt: { type: 'string', format: 'date-time' },
    rules,
    reason: text,
    previous: { anyOf: [ref('Reference'), { type: 'null' }] },
    proof: ref('RecordProof'),
  });
  defs.RegistryAssessment = record({
    checkedOn: date,
    policy: ref('RegistryPolicy'),
    recommendation: { enum: ['accepted', 'changes_requested'] },
    findings: list(record({ code: key, message: text, affected: list(scope) })),
    cells: list(record({ ...scope.properties, eligible: boolean }), 1),
    matches: list(
      record({
        periodId: text,
        name: text,
        registry: text,
        profiles: strings,
        parcels: list(text, 1),
        start: date,
        end: date,
        intersections: list(
          record({ parcel: text, other: text, hectares: { type: 'number', exclusiveMinimum: 0 } }),
          1,
        ),
      }),
    ),
  });
  const result = structuredClone(defs.PilotRegistration.allOf[1]);
  const fields = {
    policyVersion: text,
    reason: { type: 'string', minLength: 3, maxLength: 1000 },
    reasonCode: key,
    assessment: ref('RegistryAssessment'),
    approvedScope: { type: 'array', items: scope, uniqueItems: true },
    resubmissionAllowed: { type: 'boolean' },
    reviewRoute: text,
  };
  delete result.properties.status;
  result.required = [...result.required.filter((k) => k !== 'status'), 'decision', ...Object.keys(fields)];
  Object.assign(result.properties, fields, { decision: text });
  const review = structuredClone(defs.RegistrationResult);
  review.required = review.required.filter((k) => k !== 'status');
  review.properties.type = { const: 'RegistrationReview' };
  review.properties.status = false;
  defs.RegistryDecision = {
    allOf: [
      result,
      {
        oneOf: [
          ...Object.entries({
            accepted: 'accepted',
            partially_accepted: 'accepted_with_conditions',
            changes_requested: 'rejected',
            rejected: 'rejected',
          }).map(([decision, status]) => ({
            allOf: [
              ref('RegistrationResult'),
              {
                type: 'object',
                properties: {
                  decision: { const: decision },
                  status: { const: status },
                  approvedScope: { type: 'array', ...(status === 'rejected' ? { maxItems: 0 } : { minItems: 1 }) },
                  resubmissionAllowed: { const: ['changes_requested', 'partially_accepted'].includes(decision) },
                },
              },
            ],
          })),
          {
            allOf: [
              review,
              {
                type: 'object',
                properties: {
                  decision: { const: 'under_review' },
                  approvedScope: { type: 'array', maxItems: 0 },
                  resubmissionAllowed: { const: false },
                },
              },
            ],
          },
        ],
      },
    ],
  };
  for (const action of ['register', 'on_register']) {
    const variant = structuredClone(defs[`Pilot_${action}`]);
    variant.properties.context.properties.profile.const = 'oncm-registration';
    if (action === 'on_register')
      variant.properties.message.oneOf[0].properties.registrationResults.items = ref('RegistryDecision');
    defs[`Registry_${action}`] = variant;
    defs[action].oneOf.push(ref(`Registry_${action}`));
  }
  return schema;
}
