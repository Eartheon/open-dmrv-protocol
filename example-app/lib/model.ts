export type Doc = Record<string, any>;

// Fictional plot boundaries in CRS84 (longitude, latitude).
function parcel(id: string, name: string, crop: string, ring: number[][]) {
    return { id, name, village: 'Thanjavur, Tamil Nadu', crop, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } };
}
export const parcels = [
    parcel('field-042', 'Kaveri North', 'Paddy / cover crop rotation', [
        [79.08, 10.77],
        [79.085, 10.7706],
        [79.0841, 10.7741],
        [79.0796, 10.7735],
    ]),
    parcel('field-043', 'Canal East', 'Paddy / pulse rotation', [
        [79.086, 10.7708],
        [79.0902, 10.7711],
        [79.0899, 10.7744],
        [79.0852, 10.7742],
    ]),
    parcel('field-044', 'Mango Bend', 'Mixed agricultural land', [
        [79.08, 10.775],
        [79.084, 10.7756],
        [79.0834, 10.7783],
        [79.0797, 10.7778],
    ]),
    parcel('survey-142', 'Kaveri West · overlap trial', 'Alternate survey of part of Kaveri North', [
        [79.078, 10.77],
        [79.082, 10.7704],
        [79.0817, 10.774],
        [79.0777, 10.7735],
    ]),
];
export function areaHa(geometry: Doc, round = true): number {
    const ring = geometry.coordinates[0] as number[][];
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
        const [lon1, lat1] = ring[i],
            [lon2, lat2] = ring[i + 1];
        sum += (((lon2 - lon1) * Math.PI) / 180) * (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180));
    }
    const hectares = (Math.abs(sum) * 6371008.8 ** 2) / 2 / 10000;
    return round ? Math.round(hectares * 100) / 100 : hectares;
}
