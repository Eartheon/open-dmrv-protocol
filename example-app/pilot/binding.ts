import { mediaType, version, validate, ProtocolError } from '@open-dmrv/sdk';
import { latest, who, verbs, developer, type Period } from './network.ts';
import { ref, now, type Sign } from './assurance.ts';
import type { Doc } from '../lib/model.ts';

// Explicit shared request fields are cross-checked against the negotiated pilot snapshot.
export function requestFields(action: string, run: Period): Doc {
    const { plan } = run;
    const methods = plan.methods.map((p: Doc) => ({ id: `urn:open-dmrv:pilot:${p.code}`, version: p.version }));
    switch (action) {
        case 'register':
            return { registrations: [{ kind: 'Activity', object: { id: run.projectId, plan } }] };
        case 'monitor':
            return {
                registration: ref(latest(run, 'register')!),
                observationRequest: {
                    phenomena: plan.profiles,
                    temporal: { start: plan.start, end: plan.end },
                    spatial: { crs: 'OGC:CRS84', parcels: plan.sites.map((s: Doc) => ({ id: s.id, geometry: s.geometry })) },
                },
            };
        case 'report':
            return {
                evidence: [ref(latest(run, 'monitor')!)],
                methodologies: methods,
                claimTypes: [...new Set(plan.methods.map((m: Doc) => (m.unit === 'tCO2e' ? 'CarbonOutcomeClaim' : 'ObservationClaim')))],
            };
        case 'verify':
            return { report: ref(latest(run, 'report')!) };
        case 'attest':
            return { report: ref(latest(run, 'report')!), verificationResult: ref(latest(run, 'verify')!) };
        default:
            return {};
    }
}

const collections: Record<string, string> = {
    RegistrationResult: 'registrations',
    EvidenceManifest: 'evidence-manifests',
    Claim: 'claims',
    PeriodReport: 'reports',
    VerificationResult: 'verification-results',
    Attestation: 'attestations',
};
export function resolver(id: string, baseUrl: string, sign: Sign, get: (key: string) => any, put: (key: string, value: unknown) => unknown) {
    const party = who(id);
    const actions = verbs.filter((v) => party.roles.includes(v));
    if (id === developer) actions.push(...verbs.map((v) => 'on_' + v));
    function publish(doc: Doc) {
        const type = Array.isArray(doc.type) ? doc.type[0] : doc.type;
        if (!Object.hasOwn(collections, type)) return;
        const key = `resource:${collections[type]}:${doc.id}`;
        if (get(key)) throw new ProtocolError('CONFLICTING_REVISION', 'Object identifier already published.');
        put(key, doc);
        put('status:' + doc.id, sign({ objectId: doc.id, objectType: type, issuer: id, status: 'active', effectiveFrom: doc.issuedAt }));
        if (doc.revisionOf) {
            const prior = get('status:' + doc.revisionOf);
            if (prior) {
                const { proof, ...previous } = prior;
                put('status:' + doc.revisionOf, sign({ ...previous, status: 'superseded', effectiveFrom: doc.issuedAt, supersededBy: doc.id }));
            }
        }
        if (type === 'PeriodReport') doc.claims.forEach(publish);
    }
    function read(path: string) {
        if (path === '/.well-known/open-dmrv') {
            return validate(
                'Capabilities',
                sign({
                    protocol: 'org.open-dmrv',
                    version,
                    profiles: id === developer || actions.includes('register') ? ['oncm-pilot', 'oncm-registration'] : ['oncm-pilot'],
                    partyId: id,
                    agentId: id + '-api',
                    actions,
                    baseUrl,
                    mediaType,
                    retentionDays: 365,
                    verificationMethods: [`urn:pilot:${id}#1`],
                    issuedAt: now(),
                })
            );
        }
        const match = /^\/([a-z-]+)\/([^/?]+)$/.exec(path);
        if (match) {
            const [, collection, encoded] = match;
            const key = decodeURIComponent(encoded);
            if (collection === 'status') {
                const status = get('status:' + key);
                if (status) return validate('Status', status);
            }
            if (Object.values(collections).includes(collection)) {
                const doc = get(`resource:${collection}:${key}`);
                if (doc) return doc;
            }
        }
        throw new ProtocolError('OBJECT_NOT_FOUND', 'Unknown local object.');
    }
    function transition(objectId: string, status: string, reason: string) {
        const previous = get('status:' + objectId);
        const transitions: Record<string, string[]> = { active: ['suspended', 'revoked', 'expired'], suspended: ['active', 'revoked', 'expired'] };
        if (!['Attestation', 'RegistrationResult'].includes(previous?.objectType) || !transitions[previous.status]?.includes(status))
            throw new ProtocolError('CONFLICTING_REVISION', 'Status transition is unavailable. Revocation and expiry are final.');
        if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500)
            throw new ProtocolError('SCHEMA_INVALID', 'Give a public reason (3–500 characters).');
        const effectiveFrom = now();
        const updated = validate(
            'Status',
            sign({
                objectId,
                objectType: previous.objectType,
                issuer: id,
                status,
                effectiveFrom,
                reason: reason.trim(),
                ...(status === 'revoked' ? { revokedAt: effectiveFrom } : {}),
            })
        );
        put('status-history:' + objectId, [...(get('status-history:' + objectId) ?? []), previous]);
        put('status:' + objectId, updated);
        return updated;
    }
    return { publish, read, transition };
}
