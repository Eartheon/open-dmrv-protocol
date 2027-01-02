'use client';
import { useState } from 'react';
import { fields, months, profiles } from '@/pilot/profiles';
import { developer, labels, programmes, who } from '@/pilot/network';
import type { Doc } from '@/lib/model';
import { Grid, Tree } from './pilot-report';
import { FieldMap } from './field-map';
import { CropCalendar } from './pilot-calendar';
import { calendar } from '@/pilot/lifecycle';
import { intersections } from '@/pilot/spatial';
import { Screening } from './pilot-registration';

const initial = {
    name: '',
    start: '2025-01-01',
    end: '2025-12-31',
    creditStart: '2025-01-01',
    creditEnd: '2034-12-31',
    projectStart: '2025-01-01',
    projectEnd: '2034-12-31',
    clock: 'realtime',
    provider: 'synthetic',
    cropCycles: [],
    buffer: 10,
    sites: ['field-042', 'field-043'],
    profiles: ['SOC'],
    register: 'bharat',
    monitor: 'terra',
    report: 'delta',
    verify: 'audit',
};
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
export function Setup({ catalog, send, busy, edit }: { catalog: Doc[]; send: (op: string, input: Doc) => Promise<any>; busy: boolean; edit: Doc | null }) {
    const [checked, setChecked] = useState<{ form: Doc; assessment: Doc } | null>(null);
    const [stage, setStage] = useState(0),
        [form, setForm] = useState<Doc>({ ...initial, ...edit }),
        [filter, setFilter] = useState('');
    const assessment = checked?.form === form ? checked.assessment : null;
    async function advance() {
        if (stage < 2) return setStage(stage + 1);
        const input = { ...form, buffer: Number(form.buffer) };
        if (assessment) return send('create', input);
        const result = await send('screen', input);
        if (result) setChecked({ form, assessment: result });
    }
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
    let calendarError = '';
    try {
        calendar(form);
        if (sites.some((s, i) => intersections([s], sites.slice(i + 1)).length))
            calendarError = 'Kaveri West overlaps Kaveri North. Select just one of these surveys.';
    } catch (e) {
        calendarError = (e as Error).message;
    }
    const stages = ['Land & dates', 'Monitoring plan', 'Participants'];
    const valid = [
        form.name.trim().length >= 2 && sites.length && datesOK && !calendarError,
        form.profiles.length && form.buffer >= 0 && form.buffer <= 100 && form.buffer !== '',
        registry && form.monitor && form.report && form.verify && (!edit || form.revisionReason.trim().length >= 3),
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
                    <div className='kicker'>Project implementor · {edit ? (form.appeal ? 'Reconsideration' : 'Edit application') : 'New registration'}</div>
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
                        <h3>Monitoring period</h3>
                        <p>One report covers these inclusive dates. Replay up to 36 months of synthetic satellite readings.</p>
                        <div className='pair'>
                            {['start', 'end'].map((k, i) => (
                                <label key={k}>
                                    {i ? 'End date' : 'Start date'}
                                    <input type='date' value={form[k]} onChange={(e) => update({ [k]: e.target.value })} />
                                </label>
                            ))}
                        </div>
                        <label>
                            Monitoring clock
                            <select value={form.clock} onChange={(e) => update({ clock: e.target.value })}>
                                <option value='realtime'>Real time · India</option>
                                <option value='simulation'>Simulation · replay by date</option>
                            </select>
                        </label>
                        <p className='hint'>
                            {form.clock === 'simulation'
                                ? 'The monitor advances a replay date. Signed results are marked simulated.'
                                : 'Reporting unlocks after the final monitoring day ends in India. Historical periods can be replayed immediately.'}
                        </p>
                        <CropCalendar start={form.start} end={form.end} cycles={form.cropCycles} change={(cropCycles) => update({ cropCycles })} />
                        <details>
                            <summary>Project lifetime & crediting window</summary>
                            <div className='pair'>
                                {['projectStart', 'projectEnd'].map((k, i) => (
                                    <label key={k}>
                                        {i ? 'Project end' : 'Project start'}
                                        <input type='date' value={form[k]} onChange={(e) => update({ [k]: e.target.value })} />
                                    </label>
                                ))}
                            </div>
                            <p>All monitoring periods must fit within this window.</p>
                            <div className='pair'>
                                {['creditStart', 'creditEnd'].map((k, i) => (
                                    <label key={k}>
                                        {i ? 'Crediting end' : 'Crediting start'}
                                        <input type='date' value={form[k]} onChange={(e) => update({ [k]: e.target.value })} />
                                    </label>
                                ))}
                            </div>
                        </details>
                        {!datesOK && <p className='warning'>Check your dates, crediting window and 36-month limit.</p>}
                        {calendarError && <p className='warning'>{calendarError}</p>}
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
                    <label>
                        Monthly satellite coverage
                        <select value={form.provider} onChange={(e) => update({ provider: e.target.value })}>
                            <option value='synthetic'>Built-in Sentinel-2 simulation</option>
                            <option value='scene-index'>Upload parcel summaries · JSON</option>
                        </select>
                    </label>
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
                                <input
                                    type='radio'
                                    name='registry'
                                    disabled={form.appeal}
                                    checked={form.register === c.registry}
                                    onChange={() => changeRegistry(c.registry)}
                                />
                                <span>
                                    {c.programme.name}
                                    <small>
                                        {c.programme.path} · {c.providers.length} participants
                                        {c.policy && (
                                            <>
                                                <br />
                                                {c.policy.rules.minimumMonths} months · {c.policy.rules.minimumHa} ha minimum
                                            </>
                                        )}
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
                    {edit && (
                        <label>
                            {form.appeal ? 'Why should the registry reconsider?' : 'What changed in this revision?'}
                            <textarea maxLength={500} value={form.revisionReason} onChange={(e) => update({ revisionReason: e.target.value })} />
                        </label>
                    )}
                    {assessment && <Screening assessment={assessment} owner />}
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
                <button className='primary' disabled={!valid || busy} onClick={advance}>
                    {['Choose monitoring plan', 'Discover participants', !assessment ? 'Check eligibility' : edit ? 'Save new revision' : 'Save draft'][stage]}{' '}
                    →
                </button>
            </div>
        </>
    );
}
