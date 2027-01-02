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
