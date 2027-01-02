'use client';
import type { Doc } from '@/lib/model';

export function CropCalendar({ cycles, start, end, change }: { cycles: Doc[]; start: string; end: string; change: (cycles: Doc[]) => void }) {
    return (
        <details open={cycles.length > 0}>
            <summary>Crop cycles · {cycles.length || 'optional'}</summary>
            <p>Enter successive seasons shared by the selected parcels. Each harvest must fall inside this monitoring period.</p>
            {cycles.map((cycle, i) => (
                <div key={i} className='receipt'>
                    <label>
                        Crop {i + 1}
                        <input
                            value={cycle.crop}
                            maxLength={80}
                            onChange={(e) => change(cycles.map((c, j) => (i === j ? { ...c, crop: e.target.value } : c)))}
                        />
                    </label>
                    <div className='pair'>
                        {['sowing', 'harvest'].map((k) => (
                            <label key={k}>
                                {k === 'sowing' ? 'Sowing' : 'Harvest'}
                                <input
                                    type='date'
                                    min={start}
                                    max={end}
                                    value={cycle[k]}
                                    onChange={(e) => change(cycles.map((c, j) => (i === j ? { ...c, [k]: e.target.value } : c)))}
                                />
                            </label>
                        ))}
                    </div>
                    <button className='minor' onClick={() => change(cycles.filter((_, j) => j !== i))}>
                        Remove cycle
                    </button>
                </div>
            ))}
            <button
                className='minor'
                disabled={cycles.length >= 36}
                onClick={() => change([...cycles, { crop: '', sowing: cycles.length ? '' : start, harvest: end }])}
            >
                + Add crop cycle
            </button>
        </details>
    );
}
