import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { compile } from 'json-schema-to-typescript';
import { version, schema, actions, media, errors, resources } from '../protocol/v0.1.0/contract.mjs';
import { withRegistration } from '../protocol/profiles/oncm-registration/contract.mjs';
import { assurance } from '../protocol/profiles/assurance/contract.mjs';
import { bundle, networkApi, release } from '../protocol/v0.3.0/contract.mjs';

const directory = `protocol/v${version}`;
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const content = (name, type = 'application/json') => ({ [type]: { schema: ref(name) } });
const responses = (status, name) => ({
  [status]: { description: name, content: content(name) },
  ...Object.fromEntries(
    [...new Set(Object.values(errors))].map((code) => [
      code,
      {
        description: Object.keys(errors)
          .filter((k) => errors[k] === code)
          .join(', '),
        content: content('Nack'),
      },
    ]),
  ),
});
const post = (name, status, result, type) => ({
  operationId: name,
  requestBody: { required: true, content: content(name, type) },
  responses: responses(status, result),
});
const paths = {};
for (const name of actions) {
  const callback = name.startsWith('on_');
  paths['/' + name] = {
    post: {
      ...post(name, callback ? 200 : 202, 'Ack', media),
      summary: callback ? `Receive a ${name.slice(3)} result` : `Request ${name}`,
      parameters: [
        {
          in: 'header',
          name: 'Idempotency-Key',
          required: true,
          description: 'Must equal context.messageId.',
          schema: ref('MessageId'),
        },
      ],
    },
  };
}
paths['/.well-known/open-dmrv'] = {
  get: { operationId: 'capabilities', security: [], responses: responses(200, 'Capabilities') },
};
paths['/evidence/access-grants'] = { post: post('AccessRequest', 201, 'AccessGrant', 'application/json') };
for (const [path, name] of Object.entries(resources)) {
  paths[`/${path}/{id}`] = {
    get: {
      operationId: `resolve${name}`,
      parameters: [
        {
          in: 'path',
          name: 'id',
          required: true,
          schema: { type: 'string', format: 'uri' },
          description: 'Percent-encode the complete ID as one segment.',
        },
      ],
      responses: responses(
        200,
        name === 'Attestation' ? 'AnyAttestation' : name === 'VerificationResult' ? 'AnyVerification' : name,
      ),
    },
  };
}
const components = JSON.parse(JSON.stringify(schema.$defs).replaceAll('#/$defs/', '#/components/schemas/'));
components.AnyAttestation = { oneOf: [ref('Attestation'), ref('PeriodAttestation')] };
components.AnyVerification = { oneOf: [ref('VerificationResult'), ref('PeriodVerification')] };
const api = {
  openapi: '3.1.0',
  jsonSchemaDialect: schema.$schema,
  info: {
    title: 'Open dMRV HTTP binding',
    version,
    description:
      'Five actions, asynchronous results, evidence grants and signed resolution. See the versioned implementer guide for cross-message rules.',
  },
  servers: [{ url: 'https://participant.example' }],
  security: [{ bearer: [] }, { mutualTLS: [] }],
  paths,
  components: {
    schemas: components,
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, mutualTLS: { type: 'mutualTLS' } },
  },
};
function emit(file, value) {
  const data = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== data)
      throw Error(`Out of date: ${file}. Run pnpm generate.`);
  } else writeFileSync(file, data);
}
emit(`${directory}/schema.json`, schema);
emit(`${directory}/openapi.json`, api);
emit(`${directory}/errors.json`, errors);
emit(`protocol/v${release}/schema.json`, bundle);
emit(`protocol/v${release}/openapi.json`, networkApi(api));
emit(`protocol/v${release}/errors.json`, errors);
for (const sdk of ['sdks/typescript', 'sdks/python/open_dmrv']) {
  emit(`${sdk}/network.json`, bundle);
  emit(`${sdk}/errors.json`, errors);
  emit(`${sdk}/store.sql`, readFileSync(`protocol/v${release}/store.sql`, 'utf8').replaceAll('\r\n', '\n'));
}
const networkDefs = JSON.parse(JSON.stringify(bundle.$defs).replaceAll('#/$defs/', '#/definitions/'));
const networkNames = Object.keys(networkDefs).filter((k) => !(k in schema.$defs) && !k.startsWith('Assurance_'));
emit(
  'sdks/typescript/network-wire.d.ts',
  await compile(
    {
      type: 'object',
      additionalProperties: false,
      definitions: networkDefs,
      required: networkNames,
      properties: Object.fromEntries(networkNames.map((k) => [k, { $ref: `#/definitions/${k}` }])),
    },
    'NetworkWire',
    { ignoreMinAndMaxItems: true },
  ),
);
const extended = withRegistration(schema);
const profileDir = 'protocol/profiles/oncm-registration';
emit(`${profileDir}/schema.json`, extended);
const extendedComponents = JSON.parse(JSON.stringify(extended.$defs).replaceAll('#/$defs/', '#/components/schemas/'));
emit(`${profileDir}/openapi.json`, {
  ...api,
  info: { ...api.info, title: 'Open dMRV with optional ONCM registration decisions' },
  components: { ...api.components, schemas: { ...components, ...extendedComponents } },
});
// The type generator uses draft-07's spelling for local definition pointers.
const sdkSchema = assurance(extended);
const definitions = JSON.parse(JSON.stringify(sdkSchema.$defs).replaceAll('#/$defs/', '#/definitions/'));
const model = {
  type: 'object',
  additionalProperties: false,
  definitions,
  required: Object.keys(definitions),
  properties: Object.fromEntries(Object.keys(definitions).map((name) => [name, { $ref: `#/definitions/${name}` }])),
};
emit('sdks/typescript/wire.d.ts', await compile(model, 'Wire', { ignoreMinAndMaxItems: true }));
for (const sdk of ['sdks/typescript', 'sdks/python/open_dmrv']) {
  if (!process.argv.includes('--check')) mkdirSync(sdk, { recursive: true });
  emit(`${sdk}/schema.json`, sdkSchema);
}
for (const sdk of ['sdks/typescript', 'sdks/python']) {
  emit(`${sdk}/LICENSE`, readFileSync('LICENSE', 'utf8').replaceAll('\r\n', '\n'));
  if (
    !readFileSync(sdk + (sdk.endsWith('python') ? '/pyproject.toml' : '/package.json'), 'utf8').includes(`"${release}"`)
  )
    throw Error('SDK version drift');
}
