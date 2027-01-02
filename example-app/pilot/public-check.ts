import type { Doc } from '../lib/model.ts';

// Browser-only verification uses Web Crypto independently of the Node signer.
function canonical(value: any): string {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object')
        return (
            '{' +
            Object.keys(value)
                .sort()
                .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
                .join(',') +
            '}'
        );
    return JSON.stringify(value);
}
const bytes = async (v: any) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(v))));
export async function browserDigest(v: any) {
    return 'sha256:' + Array.from(await bytes(v), (b) => b.toString(16).padStart(2, '0')).join('');
}
function decode(sig: string) {
    let n = 0n;
    for (const c of sig.slice(1)) {
        const i = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c);
        if (i < 0) throw Error('Invalid proof.');
        n = n * 58n + BigInt(i);
    }
    const hex = n.toString(16).padStart(64 * 2, '0');
    return Uint8Array.from(hex.match(/../g)!, (v) => parseInt(v, 16));
}
export async function verifyBundle(bundle: Doc, hash: string, issuer: string) {
    const { attestation, leaves, publicKey } = bundle;
    const { proof, ...doc } = attestation,
        { proofValue, ...opts } = proof;
    const key = await crypto.subtle.importKey('jwk', publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const data = new Uint8Array([...(await bytes(opts)), ...(await bytes(doc))]);
    let level = leaves;
    while (level.length > 1) {
        const pairs = [];
        for (let i = 0; i < level.length; i += 2) pairs.push(browserDigest([level[i], level[i + 1] ?? level[i]]));
        level = await Promise.all(pairs);
    }
    let statusSignature = false;
    if (bundle.status) {
        const { proof: statusProof, ...status } = bundle.status;
        const { proofValue: signature, ...options } = statusProof;
        statusSignature =
            status.objectId === doc.id &&
            status.issuer === issuer &&
            status.objectType === 'Attestation' &&
            options.verificationMethod === `urn:pilot:${issuer}#1` &&
            options.domain === 'sandbox.open-dmrv.local' &&
            options.proofPurpose === 'assertionMethod' &&
            (await crypto.subtle.verify(
                { name: 'ECDSA', hash: 'SHA-256' },
                key,
                decode(signature),
                new Uint8Array([...(await bytes(options)), ...(await bytes(status))])
            ));
    }
    return {
        ...(bundle.status ? { 'Status signature': statusSignature } : {}),
        'Attestation fingerprint': (await browserDigest(attestation)) === hash,
        'Evidence count': leaves.length === doc.entriesFrozen && leaves.length > 0,
        'Merkle root': level[0] === doc.evidenceRoot,
        'Authority signature':
            doc.issuer === issuer &&
            opts.verificationMethod === `urn:pilot:${issuer}#1` &&
            (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, decode(proofValue), data)),
    };
}
