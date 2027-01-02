import { keypair, sign } from '@open-dmrv/sdk';
import { Directory } from '@open-dmrv/sdk/network';
import config from '../protocol/v0.3.0/network.example.json' with { type: 'json' };
export function fixture() {
  const root = keypair(),
    domain = config.proofDomain;
  const issuer = 'network-authority',
    verificationMethod = 'urn:network:authority#1';
  const anchor = { issuer, verificationMethod, domain, publicKey: root.publicKey, businessDomain: config.domain };
  const issuedAt = Date.now();
  const signers = {};
  const keys = config.participants.map(({ partyId, roles }) => {
    const { privateKey, publicKey } = keypair(),
      method = `urn:party:${partyId}#1`;
    signers[partyId] = { privateKey, verificationMethod: method, domain };
    return {
      partyId,
      publicKey,
      verificationMethod: method,
      mandateId: `urn:mandate:${partyId}`,
      validFrom: issuedAt - 10000,
      validUntil: issuedAt + 600000,
      roles,
    };
  });
  const issue = (changes = {}) =>
    sign(
      { type: 'TrustDirectory', issuer, serial: 1, issuedAt, expiresAt: issuedAt + 600000, config, keys, ...changes },
      { ...anchor, privateKey: root.privateKey },
    );
  const directory = (id, doc = issue()) => new Directory(doc, anchor, id, 1);
  return { signers, keys, issue, directory, anchor };
}
