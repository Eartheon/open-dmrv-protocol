'use client';
import { useState } from 'react';
import { fields, months, profiles } from '@/pilot/profiles';
import { developer, labels, programmes, who } from '@/pilot/network';
import type { Doc } from '@/lib/model';
import { Grid, Tree } from './pilot-report';
import { FieldMap } from './field-map';

const initial = {
    name: '',
    start: '2025-01-01',
    end: '2025-12-31',
    creditStart: '2025-01-01',
    creditEnd: '2034-12-31',
    buffer: 10,
    sites: ['field-042', 'field-043'],
    profiles: ['SOC'],
    register: 'bharat',
    monitor: 'terra',
    report: 'delta',
    verify: 'audit',
};
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
export function Setup({ catalog, create, busy }: { catalog: Doc[]; create: (input: Doc) => void; busy: boolean }) {
    const [stage, setStage] = useState(0),
        [form, setForm] = useState<Doc>(initial),
        [filter, setFilter] = useState('');
    const update = (v: Doc) => setForm({ ...form, ...v });
    const sites = fields.filter((s) => form.sites.includes(s.id));
    const cycles = months(form).length;
    const datesOK =
        form.start &&
        form.end &&
        form.creditStart &&
        form.creditEnd &&
        form.start <= form.end &&
        form.start >= form.creditStart &&
        form.end <= form.creditEnd &&
        cycles <= 36;
    const registry = catalog.find((r) => r.registry === form.register);
    const stages = ['Land & dates', 'Monitoring plan', 'Participants'];
    const valid = [
        form.name.trim().length >= 2 && sites.length && datesOK,
        form.profiles.length && form.buffer >= 0 && form.buffer <= 100 && form.buffer !== '',
        registry && form.monitor && form.report && form.verify,
    ][stage];
    const changeRegistry = (register: string) => {
        const patch: Doc = { register };
        for (const role of ['monitor', 'report', 'verify'])
            if (!who(form[role]).registries.includes(register)) patch[role] = initial[role as 'monitor' | 'report' | 'verify'];
        update(patch);
    };
    const choose = (id: string) => update({ sites: toggle(form.sites, id) });
    return (
        <>
            <div className='heading'>
                <div>
                    <div className='kicker'>Project implementor · new registration</div>
                    <h1>{['Define the project', 'Choose what to measure', 'Build the project team'][stage]}</h1>
                </div>
                <div className='stages'>
                    {stages.map((s, i) => (
                        <button key={s} disabled={i > stage} className={stage === i ? 'chosen' : ''} onClick={() => setStage(i)}>
                            <em>0{i + 1}</em>
                            {s}
                        </button>
                    ))}
                </div>
            </div>
            {stage === 0 && (
                <div className='split'>
                    <section className='box'>
                        <h2>Project details</h2>
                        <p>Group one or more farms under a single plan. Each land steward signs before registration.</p>
                        <label>
                            Project name
                            <input
                                placeholder='e.g. Kaveri Delta Project'
                                maxLength={100}
                                value={form.name}
                                onChange={(e) => update({ name: e.target.value })}
                            />
                        </label>
                        <h3>First monitoring period</h3>
                        <p>One report covers these inclusive dates. Replay up to 36 months of synthetic satellite readings.</p>
                        <div className='pair'>
                            {['start', 'end'].map((k, i) => (
                                <label key={k}>
                                    {i ? 'End date' : 'Start date'}
                                    <input type='date' value={form[k]} onChange={(e) => update({ [k]: e.target.value })} />
                                </label>
                            ))}
                        </div>
                        <details>
                            <summary>
                                Crediting window · {form.creditStart} – {form.creditEnd}
                            </summary>
                            <p>All monitoring periods must fit within this window.</p>
                            <div className='pair'>
                                {['creditStart', 'creditEnd'].map((k, i) => (
                                    <label key={k}>
                                        {i ? 'Until' : 'From'}
                                        <input type='date' value={form[k]} onChange={(e) => update({ [k]: e.target.value })} />
                                    </label>
                                ))}
                            </div>
                        </details>
                        {!datesOK && <p className='warning'>Check your dates, crediting window and 36-month limit.</p>}
                        <div className='stats'>
                            <span>
                                <b>{sites.length}</b>Farmers
                            </span>
                            <span>
                                <b>{sites.reduce((n, s) => n + s.hectares, 0).toFixed(2)}</b>Hectares
                            </span>
                            <span>
                                <b>{datesOK ? cycles * sites.length : '—'}</b>Captures
                            </span>
                        </div>
                    </section>
                    <section className='box land'>
                        <div className='line'>
                            <h2>Participating land</h2>
                            <span className='tag'>Thanjavur · TN</span>
                        </div>
                        <FieldMap selected={form.sites[0] || ''} selection={form.sites} onSelect={choose} compact />
                        <p>Choose mapped parcels. All boundaries and farmer identities are illustrative.</p>
                        {fields.map((s) => (
                            <label key={s.id} className={'option ' + (form.sites.includes(s.id) ? 'selected' : '')}>
                                <input type='checkbox' checked={form.sites.includes(s.id)} onChange={() => choose(s.id)} />
                                <span>
                                    {s.name}
                                    <small>
                                        {who(s.controller).name} · {s.crop}
                                    </small>
                                </span>
                                <strong>{s.hectares} ha</strong>
                            </label>
                        ))}
                    </section>
                </div>
            )}
            {stage === 1 && (
                <section className='box'>
                    <h2>Outcome profiles</h2>
                    <p>
                        Choose one or more. Each produces a separate signed claim. The selected version, formula, parcels and buffer are frozen for this period.
                    </p>
                    <div className='tiles'>
                        {Object.entries(profiles).map(([code, p]) => (
                            <label key={code} className={'option ' + (form.profiles.includes(code) ? 'selected' : '')}>
                                <input
                                    type='checkbox'
                                    checked={form.profiles.includes(code)}
                                    onChange={() => update({ profiles: toggle(form.profiles, code) })}
                                />
                                <span>
                                    {p.title}
                                    <small>
                                        {code} · {p.kind} · {p.unit}
                                    </small>
                                </span>
                            </label>
                        ))}
                    </div>
                    <div className='pair'>
                        <label>
                            Carbon buffer (%)
                            <input type='number' min='0' max='100' value={form.buffer} onChange={(e) => update({ buffer: e.target.value })} />
                        </label>
                        <p>
                            Apply the deduction to carbon estimates only. Monthly satellite readings are mandatory for every parcel. Field data supplies the
                            method inputs.
                        </p>
                    </div>
                    {form.profiles.map((code: string) => (
                        <details key={code}>
                            <summary>{code} v1 · inputs and formula</summary>
                            <p>{profiles[code].formula}</p>
                            <Grid
                                head={['Input', 'Unit', 'Aggregation', 'Required', 'Support']}
                                rows={profiles[code].params.map((p) => [p.key, p.unit, p.aggregation, p.required ? 'Yes' : 'No', p.evidence])}
                            />
                        </details>
                    ))}
                </section>
            )}
            {stage === 2 && (
                <section className='box'>
                    <div className='line'>
                        <h2>Programme registry</h2>
                        <span className='tag'>Simulated Beckn discovery</span>
                    </div>
                    <p>Results from two registry APIs. Select a programme to see its eligible organisations. Both pathways are fictional.</p>
                    <div className='pair'>
                        {catalog.map((c) => (
                            <label key={c.registry} className={'option ' + (form.register === c.registry ? 'selected' : '')}>
                                <input type='radio' name='registry' checked={form.register === c.registry} onChange={() => changeRegistry(c.registry)} />
                                <span>
                                    {c.programme.name}
                                    <small>
                                        {c.programme.path} · {c.providers.length} participants
                                    </small>
                                </span>
                            </label>
                        ))}
                    </div>
                    <label>
                        Find a provider or capability
                        <input type='search' value={filter} onChange={(e) => setFilter(e.target.value)} placeholder='Search names, services or roles' />
                    </label>
                    <div className='tiles'>
                        {['monitor', 'report', 'verify'].map((role) => (
                            <div key={role}>
                                <h3>{labels[role]}</h3>
                                <p>{role === 'verify' ? 'An independent third party is required.' : 'Assign only this role, even if more are offered.'}</p>
                                {registry?.providers
                                    .filter(
                                        (p: Doc) =>
                                            p.roles.includes(role) && `${p.name} ${p.roles.join(' ')} ${p.detail}`.toLowerCase().includes(filter.toLowerCase())
                                    )
                                    .map((p: Doc) => (
                                        <label key={p.id} className={'option ' + (form[role] === p.id ? 'selected' : '')}>
                                            <input type='radio' name={role} checked={form[role] === p.id} onChange={() => update({ [role]: p.id })} />
                                            <span>
                                                {p.name}
                                                {p.id === developer ? ' (you)' : ''}
                                                <small>{p.detail}</small>
                                                <small>
                                                    {p.roles.join(' · ')} {p.accreditation?.number}
                                                </small>
                                            </span>
                                        </label>
                                    ))}
                                <p>
                                    Assigned: <b>{who(form[role]).name}</b>
                                </p>
                            </div>
                        ))}
                    </div>
                    <div className='receipt'>
                        <b>Attestation · {who(programmes[form.register].authority).name}</b>
                        <p>The selected registry designates the authority. It can endorse a qualified verification. No credits are issued.</p>
                    </div>
                    {registry && (
                        <details>
                            <summary>All participants and capabilities · {registry.providers.length}</summary>
                            <Grid
                                head={['Participant', 'Offered roles', 'Capability', 'Local endpoint']}
                                rows={registry.providers.map((p: Doc) => [p.name, p.roles.join(', '), p.detail, p.endpoint])}
                            />
                        </details>
                    )}
                    <details>
                        <summary>Discovery responses · /search → on_search</summary>
                        <Tree value={catalog} />
                    </details>
                </section>
            )}
            <div className='actions'>
                {stage > 0 && (
                    <button className='minor' onClick={() => setStage(stage - 1)}>
                        ← Back
                    </button>
                )}
                <span>
                    {stage === 0
                        ? valid
                            ? `${sites.length} parcels · ${cycles} months`
                            : 'Enter a name and select land.'
                        : `${form.name} · ${form.profiles.join(' / ')}`}
                </span>
                <button
                    className='primary'
                    disabled={!valid || busy}
                    onClick={() => (stage === 2 ? create({ ...form, buffer: Number(form.buffer) }) : setStage(stage + 1))}
                >
                    {['Choose monitoring plan', 'Discover participants', 'Save plan & start consent'][stage]} →
                </button>
            </div>
        </>
    );
}
