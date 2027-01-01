import {
  createHash,
  generateKeyPairSync,
  sign as ecSign,
  verify as ecVerify,
  createPrivateKey,
  createPublicKey,
} from 'node:crypto';

// RFC 8785: ECMAScript primitive serialization; recursive UTF-16 key sorting.
// Reject values outside I-JSON instead of silently changing the protected data.
export function canonicalize(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new Error('Lone surrogate is not I-JSON');
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      throw new Error('Number outside interoperable JSON range');
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalize).join(',') + ']';
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => canonicalize(k) + ':' + canonicalize(value[k]))
        .join(',') +
      '}'
    );
  }
  throw new Error('Unsupported I-JSON value');
}
export const hash = (value) => createHash('sha256').update(value).digest();
export const digest = (value) => 'sha256:' + hash(canonicalize(value)).toString('hex');
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0')),
    out = '';
  while (n > 0n) {
    out = alphabet[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out;
}
function unbase58(input) {
  let n = 0n;
  for (const c of input) {
    const i = alphabet.indexOf(c);
    if (i < 0) throw Error('Invalid base58');
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return Buffer.concat([
    Buffer.alloc(input.match(/^1*/)?.[0].length || 0),
    n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex'),
  ]);
}
export function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    publicKeyJwk: publicKey.export({ format: 'jwk' }),
  };
}
function proofData(document, proof) {
  return Buffer.concat([hash(canonicalize(proof)), hash(canonicalize(document))]);
}
function p256(key) {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1')
    throw Error('Expected a P-256 key');
  return key;
}
export function sign(document, { privateKey, verificationMethod, domain, purpose = 'assertionMethod', challenge }) {
  if (!verificationMethod || !domain) throw Error('A verification method and domain are required');
  const { proof: _unused, ...unsigned } = document;
  const proof = {
    type: 'DataIntegrityProof',
    cryptosuite: 'ecdsa-jcs-2019',
    created: new Date().toISOString(),
    verificationMethod,
    proofPurpose: purpose,
    domain,
  };
  if (unsigned['@context']) proof['@context'] = unsigned['@context'];
  if (challenge) proof.challenge = challenge;
  const bytes = ecSign('sha256', proofData(unsigned, proof), {
    key: p256(createPrivateKey(privateKey)),
    dsaEncoding: 'ieee-p1363',
  });
  return { ...unsigned, proof: { ...proof, proofValue: 'z' + base58(bytes) } };
}
export function verify(document, { publicKey, verificationMethod, domain, purpose = 'assertionMethod', challenge }) {
  try {
    const { proof, ...unsigned } = document;
    if (
      !proof ||
      proof.type !== 'DataIntegrityProof' ||
      proof.cryptosuite !== 'ecdsa-jcs-2019' ||
      !/^z[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.proofValue)
    )
      return false;
    if (
      !domain ||
      !verificationMethod ||
      proof.domain !== domain ||
      proof.verificationMethod !== verificationMethod ||
      proof.proofPurpose !== purpose ||
      proof.challenge !== challenge
    )
      return false;
    const { proofValue, ...options } = proof;
    if (canonicalize(options['@context'] ?? null) !== canonicalize(unsigned['@context'] ?? null)) return false;
    const bytes = unbase58(proofValue.slice(1));
    if (bytes.length !== 64) return false;
    return ecVerify(
      'sha256',
      proofData(unsigned, options),
      { key: p256(createPublicKey(publicKey)), dsaEncoding: 'ieee-p1363' },
      bytes,
    );
  } catch {
    return false;
  }
}
