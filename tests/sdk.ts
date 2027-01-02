import { acknowledge, envelope, keypair, validate, verifyEnvelope, type Wire, type Signer } from '@open-dmrv/sdk';

const { privateKey, publicKey } = keypair();
const signer: Signer = { privateKey, domain: 'network.example', verificationMethod: 'urn:issuer:1' };
const message: Wire['Core_verify']['message'] = {
  claim: { id: 'urn:claim:1', digest: 'sha256:' + '0'.repeat(64) },
  verificationScope: ['authenticity'],
};
const packet = envelope(
  {
    action: 'verify',
    activityId: 'urn:activity:1',
    domain: 'agriculture',
    transactionId: `urn:uuid:${crypto.randomUUID()}`,
    sender: { partyId: 'one', agentId: '1', role: 'implement' },
    receiver: { partyId: 'two', agentId: '2', role: 'verify' },
    subjects: ['urn:field:1'],
    callbackUri: 'https://one.example/on_verify',
  },
  message,
  signer,
);
const request = verifyEnvelope(
  packet,
  { publicKey, domain: signer.domain, verificationMethod: signer.verificationMethod },
  'verify',
);
const ack: Wire['Ack'] = validate('Ack', acknowledge(request, signer));
const action: 'verify' = validate('Core_verify', request).context.action;
void [ack, action];
import { Network, Directory, check } from '@open-dmrv/sdk/network';
function route(config: unknown, trust: Directory) {
  const network = new Network(check('NetworkConfig', config), 'implementer');
  return trust.authenticate(
    envelope(
      network.context('assurance', 'verify', 'urn:activity:1', `urn:uuid:${crypto.randomUUID()}`, ['parcel']),
      message,
      signer,
    ),
    false,
  );
}
void route;
import { Client, Provider } from '@open-dmrv/sdk/network';
async function typed(client: Client, provider: Provider) {
  const input = { provider: 'assurance', subjects: ['parcel'], activityId: 'urn:activity:1' };
  const job = client.verify({ ...input, ...message, callbackUri: 'https://hooks.example.org/on_verify' });
  // @ts-expect-error The override must be one concrete URL.
  client.verify({ ...input, ...message, callbackUri: ['https://hooks.example.org/on_verify'] });
  const receipt = await job.waitForAcknowledgement();
  const signed = await job.waitForResult();
  const result: Wire['VerificationResult'] = signed;
  // @ts-expect-error a verify input cannot be submitted to the monitor operation
  client.monitor({ ...input, ...message });
  const request = provider.pending('verify')[0];
  // @ts-expect-error a verification request cannot be answered with an attestation
  provider.respondToAttestation(request, result);
  return [receipt, result];
}
void typed;
import { assuranceBundle, reference, type AssuranceRecord } from '@open-dmrv/sdk/network';
function submitHistory(client: Client, records: AssuranceRecord[]) {
  const activity = records[0],
    claim = records.at(-2);
  if (activity.type !== 'Activity' || !claim || !Array.isArray(claim.type)) throw Error('Check history');
  return client.verify({
    provider: 'assurance',
    activityId: activity.id,
    transactionId: activity.periodId,
    subjects: activity.scope.subjects,
    assurance: assuranceBundle(records),
    claim: reference(claim),
    verificationScope: ['provenance', 'evidenceIntegrity', 'recalculation'],
  });
}
void submitHistory;
async function advance(client: Client, records: AssuranceRecord[]) {
  const verification = await submitHistory(client, records).waitForResult();
  const basis: string = verification.basis;
  return [basis, assuranceBundle([...records, verification])];
}
void advance;
