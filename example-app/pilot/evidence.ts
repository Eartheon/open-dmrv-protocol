import type { Doc } from '../lib/model.ts';
import { hash } from '../server/crypto.ts';
import { check, dateOK, header } from './profiles.ts';
import { monitoring } from './lifecycle.ts';

export function draft(plan: Doc, input: Doc, prior?: Doc) {
    const state = monitoring(plan, input.asOf);
    check(!prior || !state.simulation || state.day >= prior.day, 'The simulation clock cannot move backwards.');
    check(state.day >= plan.start, 'Monitoring has not started.');
    const csv = input.csv;
    check(typeof csv === 'string' && Buffer.byteLength(csv) <= 256000, 'Upload a CSV up to 250 KiB.');
    const [columns, ...lines] = csv
        .replace(/^\uFEFF/, '')
        .trim()
        .split(/\r?\n/);
    check(columns === header && lines.length > 0 && lines.length <= 1500, 'Use the supplied header with 1–1,500 observations.');
    for (const line of lines) {
        const row = line.split(',').map((s) => s.trim());
        check(row.length === 9 && plan.sites.some((s: Doc) => s.id === row[0]) && plan.profiles.includes(row[1]), 'Check draft columns, parcel and profile.');
        check(
            dateOK(row[5]) && row[5] >= plan.start && row[5] <= plan.end && row[5] <= state.day,
            'A draft observation falls outside the elapsed monitoring dates.'
        );
    }
    return { day: state.day, csv, rows: lines.length, version: (prior?.version ?? 0) + 1, savedAt: new Date().toISOString() };
}

export function supportingFiles(plan: Doc, files: Doc[] = [], asOf?: string) {
    check(Array.isArray(files) && files.length <= 4, 'Attach up to four supporting files.');
    const fingerprints = new Set<string>();
    return files.map((file) => {
        const { name, data, site, observed, source } = file;
        check(typeof name === 'string' && /^[\w .()-]{1,100}\.(png|jpe?g|pdf)$/i.test(name), 'Use a simple PDF, PNG or JPEG filename.');
        check(typeof source === 'string' && source.trim().length >= 2 && source.length <= 100, 'Add a lab, photographer or device reference.');
        check(
            plan.sites.some((s: Doc) => s.id === site) &&
                dateOK(observed) &&
                observed >= plan.start &&
                observed <= plan.end &&
                observed <= monitoring(plan, asOf).day,
            'Select a parcel and elapsed observation date for every attachment.'
        );
        check(typeof data === 'string' && data.length <= 700000, 'Supporting files must each be at most 512 KiB.');
        const bytes = Buffer.from(data, 'base64');
        check(bytes.length > 8 && bytes.length <= 524288 && bytes.toString('base64') === data, 'Invalid attachment encoding or size.');
        const mediaType = /\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
        const magic = mediaType === 'application/pdf' ? '255044462d' : mediaType === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
        check(bytes.subarray(0, 8).toString('hex').startsWith(magic), 'File header does not match the extension.');
        const digest = 'sha256:' + hash(bytes).toString('hex');
        check(!fingerprints.has(digest), 'Repeated supporting file.');
        fingerprints.add(digest);
        return { data, descriptor: { name, mediaType, sizeBytes: bytes.length, digest }, metadata: { source: source.trim(), site, observed, digest } };
    });
}
