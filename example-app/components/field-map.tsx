'use client';
import { useEffect, useRef, useState } from 'react';
import type { Map as MapboxMap, GeoJSONSource } from 'mapbox-gl';
import type { Polygon } from 'geojson';
import { parcels, areaHa } from '@/lib/model';

export function FieldMap({
    selected,
    selection,
    onSelect,
    compact = false,
}: {
    selected: string;
    selection?: string[];
    onSelect?: (id: string) => void;
    compact?: boolean;
}) {
    const container = useRef<HTMLDivElement>(null),
        map = useRef<MapboxMap | null>(null),
        selectRef = useRef(onSelect),
        selectedRef = useRef(selection ?? [selected]);
    selectRef.current = onSelect;
    selectedRef.current = selection ?? [selected];
    const [token, setToken] = useState(''),
        [loaded, setLoaded] = useState(false),
        [draft, setDraft] = useState(''),
        [error, setError] = useState(''),
        [edit, setEdit] = useState(false);
    const field = parcels.find((p) => p.id === selected) || parcels[0];
    useEffect(() => {
        setToken(process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN || localStorage.getItem('dmrv-mapbox-token') || '');
    }, []);
    const collection = () => ({
        type: 'FeatureCollection' as const,
        features: parcels.map((p) => ({
            type: 'Feature' as const,
            id: p.id,
            properties: { id: p.id, name: p.name, selected: selectedRef.current.includes(p.id) },
            geometry: p.geometry as Polygon,
        })),
    });
    useEffect(() => {
        if (!token || !container.current) return;
        let disposed = false;
        setLoaded(false);
        setError('');
        import('mapbox-gl')
            .then(({ default: mapboxgl }) => {
                if (disposed) return;
                try {
                    const instance = new mapboxgl.Map({
                        container: container.current!,
                        accessToken: token,
                        style: process.env.NEXT_PUBLIC_MAPBOX_STYLE || 'mapbox://styles/mapbox/standard',
                        config: { basemap: { lightPreset: 'day', showPointOfInterestLabels: false } },
                        center: [79.0847, 10.7741],
                        zoom: 14.8,
                        attributionControl: true,
                    });
                    map.current = instance;
                    instance.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'top-right');
                    instance.on('error', () => setError('Mapbox could not load. Check the token, URL restrictions and network connection.'));
                    instance.on('load', () => {
                        if (disposed) return;
                        instance.addSource('fields', { type: 'geojson', data: collection() });
                        instance.addLayer({
                            id: 'field-fill',
                            type: 'fill',
                            source: 'fields',
                            paint: {
                                'fill-color': ['case', ['get', 'selected'], '#cbdca5', '#ffffff'],
                                'fill-opacity': ['case', ['get', 'selected'], 0.35, 0.12],
                            },
                        });
                        instance.addLayer({
                            id: 'field-border',
                            type: 'line',
                            source: 'fields',
                            paint: { 'line-color': ['case', ['get', 'selected'], '#e7ff9b', '#ffffff'], 'line-width': ['case', ['get', 'selected'], 3, 1.5] },
                        });
                        instance.addLayer({
                            id: 'field-label',
                            type: 'symbol',
                            source: 'fields',
                            layout: { 'text-field': ['get', 'name'], 'text-size': 12 },
                            paint: { 'text-color': '#fff', 'text-halo-color': '#243c2a', 'text-halo-width': 2 },
                        });
                        instance.on('click', 'field-fill', (e) => {
                            const id = e.features?.[0]?.properties?.id;
                            if (id) selectRef.current?.(id);
                        });
                        instance.on('mouseenter', 'field-fill', () => {
                            instance.getCanvas().style.cursor = selectRef.current ? 'pointer' : 'default';
                        });
                        instance.on('mouseleave', 'field-fill', () => {
                            instance.getCanvas().style.cursor = '';
                        });
                        instance.fitBounds(
                            [
                                [79.077, 10.7693],
                                [79.091, 10.779],
                            ],
                            { padding: 35, duration: 0 }
                        );
                        setLoaded(true);
                    });
                } catch {
                    setError('Mapbox requires WebGL. Enable browser hardware acceleration to view the map.');
                }
            })
            .catch(() => setError('Mapbox could not initialise.'));
        return () => {
            disposed = true;
            map.current?.remove();
            map.current = null;
        };
        // Each instance reads current selection from refs when the asynchronous map finishes loading.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);
    useEffect(() => {
        const source = map.current?.getSource('fields') as GeoJSONSource | undefined;
        source?.setData(collection());
    }, [selected, selection]);
    const points = (parcel: typeof field) =>
        parcel.geometry.coordinates[0].map(([lon, lat]) => `${40 + ((lon - 79.077) / 0.014) * 520},${300 - ((lat - 10.7693) / 0.0097) * 260}`).join(' ');
    return (
        <section className={'field-map ' + (compact ? 'compact' : '')} aria-label='Mapbox land parcel map'>
            <div ref={container} className='map-container' />
            {(!loaded || error) && (
                <div className='coordinate-preview'>
                    <div className='preview-label'>GEOGRAPHIC BOUNDARY PREVIEW</div>
                    <svg viewBox='0 0 600 340' role='group' aria-label='Mapped parcels · select land'>
                        <defs>
                            <pattern id='coordinate-grid' width='60' height='44' patternUnits='userSpaceOnUse'>
                                <path d='M 60 0 L 0 0 0 44' fill='none' stroke='#91a38c' strokeWidth='.6' />
                            </pattern>
                        </defs>
                        <rect width='600' height='340' fill='url(#coordinate-grid)' />
                        {parcels.map((p) => (
                            <g
                                key={p.id}
                                role='button'
                                tabIndex={0}
                                aria-pressed={selectedRef.current.includes(p.id)}
                                aria-label={p.name}
                                style={{ cursor: 'pointer' }}
                                onClick={() => onSelect?.(p.id)}
                                onKeyDown={(e) => {
                                    if (e.key === ' ' || e.key === 'Enter') {
                                        e.preventDefault();
                                        onSelect?.(p.id);
                                    }
                                }}
                            >
                                <polygon
                                    points={points(p)}
                                    fill='#cbdca5'
                                    fillOpacity={selectedRef.current.includes(p.id) ? '.65' : '.12'}
                                    stroke='#e4f3bd'
                                    strokeWidth='2'
                                />
                                <text
                                    x={p.id === 'field-043' ? 440 : p.id === 'survey-142' ? 140 : 240}
                                    y={p.id === 'field-044' ? 100 : p.id === 'survey-142' ? 235 : 200}
                                    textAnchor='middle'
                                    fontSize='17'
                                    fontWeight='600'
                                    fill={selectedRef.current.includes(p.id) ? '#143e31' : '#ebf8df'}
                                >
                                    {p.name.split(' · ')[0]}
                                </text>
                            </g>
                        ))}
                        <text x='20' y='325' fill='#d7e0d4' fontSize='10'>
                            79.0770° E
                        </text>
                        <text x='502' y='325' fill='#d7e0d4' fontSize='10'>
                            79.0910° E
                        </text>
                        <text x='20' y='45' fill='#d7e0d4' fontSize='10'>
                            10.7790° N
                        </text>
                    </svg>
                    <div className='preview-caption'>
                        <b>Real coordinates. Mapbox ready.</b>
                        <span>Add your token to load satellite imagery.</span>
                    </div>
                </div>
            )}
            <div className='map-heading'>
                <span className='live-dot' /> THANJAVUR · TAMIL NADU <span>OGC:CRS84</span>
            </div>
            {error && (
                <div className='map-error' role='alert'>
                    {error}
                </div>
            )}
            <div className='map-bottom'>
                <div>
                    <strong>{selection ? `${selection.length} parcels selected` : field.name}</strong>
                    {!selection && (
                        <span>
                            {areaHa(field.geometry)} ha · {field.geometry.coordinates[0][0][1].toFixed(4)}° N, {field.geometry.coordinates[0][0][0].toFixed(4)}°
                            E
                        </span>
                    )}
                </div>
                <button className='map-key' onClick={() => setEdit(!edit)}>
                    Mapbox settings
                </button>
            </div>
            {edit && (
                <div className='token-editor'>
                    <button style={{ float: 'right' }} onClick={() => setEdit(false)}>
                        Close
                    </button>
                    <label htmlFor='map-token'>Public Mapbox token</label>
                    <input id='map-token' value={draft} onChange={(e) => setDraft(e.target.value)} placeholder='pk.…' />
                    <button
                        onClick={() => {
                            if (draft.startsWith('pk.')) {
                                localStorage.setItem('dmrv-mapbox-token', draft);
                                setToken(draft);
                                setEdit(false);
                            } else setError('Use a public browser token beginning with pk.');
                        }}
                    >
                        Load map
                    </button>
                    <small>Stored in this browser. You can also set NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN in .env.local.</small>
                </div>
            )}
            <span className='map-disclaimer'>Demonstration polygons at real locations; boundaries are not cadastral records.</span>
        </section>
    );
}
