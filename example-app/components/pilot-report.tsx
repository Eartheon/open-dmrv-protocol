'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { browserDigest } from '@/pilot/public-check';
import { latest, who, type Period } from '@/pilot/network';
import { profiles } from '@/pilot/profiles';
import { resultNames } from '@/pilot/registration';
import type { Doc } from '@/lib/model';

export const short = (s: string) => (s?.length > 24 ? s.slice(0, 12) + '…' + s.slice(-7) : s);
export const ist = (s: string) => new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export function download(name: string, content: string | Uint8Array<ArrayBuffer>) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
        new Blob([content], { type: typeof content !== 'string' ? 'application/octet-stream' : name.endsWith('csv') ? 'text/csv' : 'application/json' })
    );
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function Node({ name, value, depth = 0 }: { name: string; value: any; depth?: number }) {
    const [open, setOpen] = useState(depth === 0);
    const label = <b>{name}</b>;
    if (value === null || typeof value !== 'object')
        return (
            <div className='node'>
                {label}: <span>{JSON.stringify(value)}</span>
            </div>
        );
    const keys = Object.keys(value),
        array = Array.isArray(value);
    return (
        <div className='node'>
            <button type='button' aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? '▾' : '▸'} {label} <i>{array ? `[${keys.length}]` : `{${keys.length}}`}</i>
            </button>
            {open && (
                <div>
                    {keys.map((k) => (
                        <Node key={k} name={k} value={value[k]} depth={depth + 1} />
                    ))}
                </div>
            )}
        </div>
    );
}
export function Tree({ value, label = 'Document' }: { value: any; label?: string }) {
    const [copied, setCopied] = useState(false);
    const text = () => JSON.stringify(value, null, 2);
    return (
        <div className='tree'>
            <div className='bar'>
                <span>JSON · expand a field</span>
                <button
                    onClick={async () => {
                        await navigator.clipboard.writeText(text());
                        setCopied(true);
                    }}
                >
                    {copied ? 'Copied' : 'Copy'}
                </button>
                <button onClick={() => download('open-dmrv.json', text())}>Download</button>
            </div>
            <Node name={label} value={value} />
        </div>
    );
}
export function Grid({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
    return (
        <div className='scroll'>
            <table>
                <thead>
                    <tr>
                        {head.map((h) => (
                            <th key={h}>{h}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, i) => (
                        <tr key={i}>
                            {r.map((v, j) => (
                                <td key={j}>{v ?? '—'}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
export function Quality({ qc }: { qc: Doc }) {
    return (
        <>
            <p>
                <strong>{qc.score} / 100</strong> · {qc.covered} active readings · {qc.blocking ? 'Blocked — correct the CSV' : 'No blocking findings'} ·{' '}
                {qc.engine}
            </p>
            {!!qc.findings.length && <Grid head={['Severity', 'Check', 'Finding']} rows={qc.findings.map((f: Doc) => [f.severity, f.code, f.detail])} />}
        </>
    );
}
export function Numbers({ results }: { results: Doc[] }) {
    return (
        <Grid
            head={['Profile', 'Outcome', 'Gross', 'Buffer', 'Computed', 'Claimed', 'Unit']}
            rows={results.map((r) => [r.code, r.kind, r.gross, r.buffer, r.net, r.claimed, r.unit])}
        />
    );
}
function Section({ n, title, children }: { n: string; title: string; children: ReactNode }) {
    return (
        <details className='section' open={n === '01' || n === '06'}>
            <summary>
                <span>{n}</span>
                {title}
            </summary>
            {children}
        </details>
    );
}
export function ProofLink({ doc }: { doc: Doc }) {
    const [hash, setHash] = useState('');
    useEffect(() => {
        browserDigest(doc).then(setHash);
    }, [doc]);
    return hash ? (
        <p>
            <a href={`/?issuer=${doc.issuer}&proof=${encodeURIComponent(hash)}`} target='_blank' rel='noreferrer'>
                Check public proof ↗
            </a>
            <br />
            <code>{hash}</code>
        </p>
    ) : null;
}
export function Report({ run }: { run: Period }) {
    const reports = run.records.filter((r) => r.action === 'report');
    const [revision, setRevision] = useState('');
    // End a historic view before the first replacement of its report or evidence.
    const index = run.records.findIndex((d) => d.id === revision);
    const cut = index < 0 ? -1 : run.records.findIndex((d, i) => i > index && ['monitor', 'report'].includes(d.action));
    return (
        <>
            {reports.length > 0 && (
                <label className='revision'>
                    Report history
                    <select value={revision} onChange={(e) => setRevision(e.target.value)}>
                        <option value=''>Latest records</option>
                        {reports.map((r) => (
                            <option key={r.id} value={r.id}>
                                {r.reportId} · {ist(r.issuedAt)} IST
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <ReportPaper key={revision} run={cut < 0 ? run : { ...run, records: run.records.slice(0, cut) }} archived={cut >= 0} />
        </>
    );
}
function ReportPaper({ run, archived }: { run: Period; archived: boolean }) {
    const { plan, records } = run;
    const reg = latest(run, 'register'),
        m = latest(run, 'monitor'),
        r = latest(run, 'report'),
        v = latest(run, 'verify'),
        a = latest(run, 'attest');
    const current = r?.qc.evidenceRoot === m?.root ? r : undefined;
    const verified = v && v.report.id === current?.id ? v : undefined;
    const verifier = who(plan.roles.verify);
    return (
        <div className='paper'>
            <div className='line'>
                <span className='kicker'>
                    Monitoring report · {current ? `v${current.version}` : 'Draft'}
                    {archived ? ' · Superseded' : ''}
                </span>
                <button
                    className='minor'
                    onClick={() => {
                        const closed = Array.from(document.querySelectorAll<HTMLDetailsElement>('.paper details:not([open])'));
                        closed.forEach((d) => (d.open = true));
                        window.addEventListener('afterprint', () => closed.forEach((d) => (d.open = false)), { once: true });
                        window.print();
                    }}
                >
                    Print / PDF
                </button>
            </div>
            <h2>{plan.name}</h2>
            {m?.evidenceOrigin && (
                <p className='receipt'>
                    Synthetic evidence · {m.evidenceOrigin.scenario} · seed {m.evidenceOrigin.seed} · simulator {m.evidenceOrigin.generatorVersion} ·{' '}
                    {m.evidenceOrigin.fieldInput} CSV
                </p>
            )}
            <p>
                {plan.start} — {plan.end} · {plan.sites.length} {plan.sites.length === 1 ? 'parcel' : 'parcels'} ·{' '}
                {a ? 'Attested' : (verified?.outcome.replaceAll('_', ' ') ?? (current ? 'Submitted' : 'In preparation'))}
            </p>
            <Section n='01' title='Report details'>
                <Grid
                    head={['Record', 'Details']}
                    rows={[
                        ['Report', current?.reportId ?? 'Awaiting report'],
                        ['Project', run.projectId],
                        ['Period', run.id],
                        ['Registry', `${who(plan.roles.register).name} · ${reg?.projectNumber ?? resultNames[reg?.decision] ?? 'pending'}`],
                        ['Developer', who(plan.developer).name],
                        ['Prepared by', current?.preparedBy ?? who(plan.roles.report).name],
                        ['Assigned verifier', verifier.name],
                        ['Report date', current ? ist(current.issuedAt) + ' IST' : 'Pending'],
                        ['Previous period', run.previous?.id ?? 'First period'],
                    ]}
                />
                {reg?.decision && (
                    <p>
                        {resultNames[reg.decision]} · {reg.policyVersion} · {reg.reasonCode}
                        <br />
                        {reg.reason}
                    </p>
                )}
            </Section>
            <Section n='02' title='Project and monitoring plan'>
                {plan.clock && (
                    <p>
                        Project lifetime {plan.projectStart} — {plan.projectEnd}
                        <br />
                        {plan.clock === 'simulation' ? 'Simulated replay' : 'Real time · India'}
                        {m?.closure && ` · monitoring closed as of ${m.closure.asOf}`}
                    </p>
                )}
                {!!plan.cropCycles?.length && (
                    <Grid head={['Crop', 'Sowing', 'Harvest']} rows={plan.cropCycles.map((c: Doc) => [c.crop, c.sowing, c.harvest])} />
                )}
                <p>
                    {run.id} · created {ist(run.createdAt)} IST · Thanjavur, Tamil Nadu
                    <br />
                    Crediting window {plan.creditStart} — {plan.creditEnd} · {plan.buffer}% carbon buffer
                </p>
                <Grid
                    head={['Site', 'Farmer', 'ha', 'Centre · lat, lon', 'Radius']}
                    rows={plan.sites.map((s: Doc) => [
                        s.name,
                        who(s.controller).name,
                        s.hectares,
                        [...s.centre]
                            .reverse()
                            .map((n) => n.toFixed(5))
                            .join(', '),
                        s.radiusKm + ' km',
                    ])}
                />
                <Grid head={['Method', 'Version', 'Reference']} rows={plan.methods.map((p: Doc) => [p.title, p.version, p.source])} />
                <p>Monthly synthetic satellite captures and field observations · {who(plan.roles.monitor).name}. All methods are illustrative.</p>
            </Section>
            <Section n='03' title='Monitored parameters and results'>
                {current ? (
                    <Grid
                        head={['Parcel', 'Profile', 'Parameter', 'Unit', 'Rule', 'Range', 'Readings', 'Used', 'Support', 'Met', 'CSV row / scene']}
                        rows={current.parameters.map((x: Doc) => [
                            x.site,
                            x.profile,
                            x.key,
                            x.unit,
                            x.aggregation + (x.required ? ' *' : ''),
                            `${x.min}–${x.max ?? '∞'}`,
                            x.readings,
                            x.value,
                            x.evidence,
                            x.evidenceMet ? 'Yes' : 'No',
                            x.sources.join(', '),
                        ])}
                    />
                ) : (
                    <p>Parameter values appear after reporting.</p>
                )}
            </Section>
            <Section n='04' title='Evidence register'>
                {m ? (
                    <>
                        <p>
                            {m.entries.length} chained entries · {m.scenes.length} satellite captures · {m.asset.name} <code>{m.asset.digest}</code>
                        </p>
                        {!!m.support?.length && (
                            <Grid
                                head={['Supporting file', 'Source', 'Parcel', 'Date', 'SHA-256']}
                                rows={m.support.map((f: Doc) => [f.file, f.source, f.site, f.observed, short(f.digest)])}
                            />
                        )}
                        {m.sources && (
                            <>
                                <Grid
                                    head={['Provider', 'Signed record', 'Device', 'Count', 'Signed (IST)']}
                                    rows={m.sources.map((s: Doc) => [who(s.issuer).name, s.type, s.instrument, s.observations.length, ist(s.issuedAt)])}
                                />
                                {m.sources.map((s: Doc) => (
                                    <details key={s.id}>
                                        <summary>{s.type} · observations and provenance</summary>
                                        {s.fieldCollection && (
                                            <p>
                                                Lab received samples from the field collection <code>{s.fieldCollection}</code>
                                            </p>
                                        )}
                                        <Tree value={s} label='Source signature and inputs' />
                                    </details>
                                ))}
                            </>
                        )}
                        <Grid
                            head={['#', 'Parcel', 'Parameter / scene', 'Value', 'Observed', 'Source', 'File SHA-256', 'Entry SHA-256', 'Status']}
                            rows={m.entries.map((e: Doc, i: number) => [
                                e.sequence,
                                e.site,
                                e.key ?? e.product ?? e.file ?? `Withdraw #${e.withdraws}`,
                                e.key ? `${e.value} ${e.unit}` : e.product ? `NDVI ${e.ndvi}` : e.reason,
                                e.observed,
                                e.source,
                                e.fileDigest && (
                                    <code title={e.fileDigest} key={e.sequence}>
                                        {short(e.fileDigest)}
                                    </code>
                                ),
                                <code title={e.entryHash} key={i}>
                                    {short(e.entryHash)}
                                </code>,
                                i >= m.activeFrom ? 'Active' : e.withdraws ? 'Withdrawal' : 'Withdrawn',
                            ])}
                        />
                    </>
                ) : (
                    <p>Awaiting the signed evidence manifest.</p>
                )}
            </Section>
            <Section n='05' title='Data quality checks'>
                {current ? (
                    <>
                        <p>
                            {current.qc.id} · {ist(current.qc.runAt)} IST
                        </p>
                        <Quality qc={current.qc.result} />
                    </>
                ) : (
                    <p>Checks run against the latest evidence.</p>
                )}
            </Section>
            <Section n='06' title='Quantification'>
                {current ? (
                    <>
                        <Numbers results={current.claims.map((c: Doc) => c.statement.object)} />
                        {current.claims.map((c: Doc) => (
                            <details key={c.id}>
                                <summary>{profiles[c.profile].title} · working</summary>
                                <p>{c.statement.object.formula}</p>
                                {c.statement.object.working.map((w: Doc) => (
                                    <p key={w.site}>
                                        {w.site} · {w.hectares} ha ·{' '}
                                        {Object.entries(w.values)
                                            .map(([k, v]) => `${k} = ${v}`)
                                            .join(' · ')}{' '}
                                        → {w.gross} {c.statement.object.unit}
                                    </p>
                                ))}
                            </details>
                        ))}
                        <p>Removals, avoided emissions and co-benefits are reported separately.</p>
                    </>
                ) : (
                    <p>Awaiting calculations for this evidence version.</p>
                )}
            </Section>
            <Section n='07' title='Verification'>
                {plan.forward?.map((f: Doc) => (
                    <p className='receipt' key={f.id}>
                        Previous period · {f.id} · {f.profile} · Due {f.due}
                        <br />
                        {f.description}
                    </p>
                ))}
                <p>
                    {verifier.name} · {verifier.accreditation?.number} · {verifier.accreditation?.body} · all pilot profiles through{' '}
                    {verifier.accreditation?.validUntil}
                </p>
                {verified && (
                    <>
                        <p>
                            {verified.siteVisit} · {verified.statement} {verified.comment}
                        </p>
                        <Grid
                            head={['Claim', 'Verified', 'Unit', 'Decision', 'Finding']}
                            rows={verified.assessments.map((x: Doc, i: number) => [
                                x.code,
                                x.verified ?? 'Excluded',
                                x.unit,
                                verified.claimDecisions?.[i]?.decision ?? verified.outcome,
                                verified.claimDecisions?.[i]?.reason ?? verified.comment,
                            ])}
                        />
                    </>
                )}
                {records.some((d) => d.actions?.length) && (
                    <>
                        <h3>Findings and corrective actions</h3>
                        <Grid
                            head={['ID', 'Record', 'Claim', 'Assigned to', 'Due', 'Status', 'Details']}
                            rows={records.flatMap((d) => [
                                ...(d.actions ?? []).map((f: Doc) => [
                                    f.id,
                                    `Review v${d.version}`,
                                    f.profile,
                                    who(f.assignee).name,
                                    f.due ?? '—',
                                    f.status,
                                    `${f.kind} · ${f.severity} · ${f.description}${f.assessment ? ' · ' + f.assessment : ''}`,
                                ]),
                                ...(d.responses ?? []).map((r: Doc) => [
                                    r.findingId,
                                    `${d.action} v${d.version}`,
                                    '—',
                                    who(r.assignee).name,
                                    '—',
                                    r.status,
                                    r.response,
                                ]),
                            ])}
                        />
                    </>
                )}
                <Grid
                    head={['Timeline · IST', 'Organisation', 'Decision', 'Notes']}
                    rows={records
                        .filter((d) => ['report', 'verify'].includes(d.action))
                        .map((d) => [ist(d.issuedAt), who(d.issuer).name, d.outcome ?? 'Submitted', d.comment])}
                />
            </Section>
            <Section n='08' title='Attestation and integrity'>
                {a ? (
                    <>
                        <p>
                            {who(a.issuer).name} · {ist(a.issuedAt)} IST · {a.entriesFrozen} entries · {a.anchor}
                        </p>
                        <p>
                            {a.id}
                            <br />
                            Evidence root <code>{a.evidenceRoot}</code>
                        </p>
                        <p>{a.scope}</p>
                        <Grid head={['Endorsed claim', 'Quantity', 'Unit']} rows={a.quantities.map((x: Doc) => [x.code, x.verified, x.unit])} />
                        <ProofLink doc={a} />
                    </>
                ) : (
                    <p>Pending the designated authority’s decision.</p>
                )}
            </Section>
            <Section n='09' title='Credit linkage'>
                <p>No issuance. The pilot ends at attestation.</p>
            </Section>
            <Section n='10' title='Declarations and sign-off'>
                <p>{verified?.developerSignature.statement ?? 'Developer declaration recorded at verification.'}</p>
                <Grid
                    head={['Signed record', 'Issuer', 'Time · IST', 'Signing method']}
                    rows={records
                        .flatMap((d) => (d.action === 'verify' ? [d.developerSignature, d] : [d]))
                        .map((d) => [d.type + (d.version ? ' v' + d.version : ''), who(d.issuer).name, ist(d.issuedAt), d.proof.verificationMethod])}
                />
            </Section>
        </div>
    );
}
export function Incoming({ doc }: { doc: Doc }) {
    return (
        <div className='receipt'>
            <span className='kicker'>Received · {ist(doc.issuedAt)} IST</span>
            <h3>
                {who(doc.issuer).name} · {doc.type.replace(/([a-z])([A-Z])/g, '$1 $2')}
            </h3>
            {doc.action === 'consent' && (
                <p>
                    Participation {doc.decision ?? 'authorised'} for {doc.subjects.join(', ')}.
                </p>
            )}
            {doc.action === 'register' && doc.decision && (
                <>
                    <b>
                        {resultNames[doc.decision]} · {doc.policyVersion}
                    </b>
                    <p>
                        {doc.reasonCode} · {doc.reason}
                    </p>
                    {doc.approvedScope.length > 0 && (
                        <p>
                            {doc.projectNumber} {doc.approvedScope.map((c: Doc) => `${c.site} / ${c.profile}`).join(', ')}
                        </p>
                    )}
                    {doc.decision === 'rejected' && <p>{doc.reviewRoute}</p>}
                    <details>
                        <summary>Signed assessment</summary>
                        <Tree value={doc} label='Decision' />
                    </details>
                </>
            )}
            {doc.action === 'register' && !doc.decision && (
                <p>
                    {doc.projectNumber} · Plan accepted for {doc.profileVersions.join(', ')}.
                </p>
            )}
            {doc.action === 'monitor' && (
                <p>
                    {doc.entries.length - doc.activeFrom} active records including {doc.scenes.length} satellite readings. Field file: {doc.asset.name}.
                </p>
            )}
            {doc.action === 'report' && <Numbers results={doc.claims.map((c: Doc) => c.statement.object)} />}
            {doc.action === 'verify' && (
                <p>
                    {doc.outcome.replaceAll('_', ' ')} · {doc.comment}
                </p>
            )}
            {doc.action === 'attest' && (
                <p>
                    {doc.decision.replaceAll('_', ' ')} · {doc.scope}
                </p>
            )}
            <details>
                <summary>Signed JSON</summary>
                <Tree value={doc} />
            </details>
        </div>
    );
}
