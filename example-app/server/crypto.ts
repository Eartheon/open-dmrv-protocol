import { sign, verify } from '@open-dmrv/sdk';
import type { Doc } from '../lib/model.ts';
export { canonicalize, digest, hash, keypair } from '@open-dmrv/sdk';

const domain = 'sandbox.open-dmrv.local';
export function signObject(doc: Doc, privateKey: string, verificationMethod: string, purpose = 'assertionMethod', challenge?: string): Doc {
    return sign(doc, { privateKey, verificationMethod, purpose, challenge, domain });
}
// The participant resolves the expected issuer and purpose before calling this adapter.
export function verifyObject(doc: Doc, publicKey: string) {
    return verify(doc, {
        publicKey,
        verificationMethod: doc?.proof?.verificationMethod,
        purpose: doc?.proof?.proofPurpose,
        challenge: doc?.proof?.challenge,
        domain,
    });
}
