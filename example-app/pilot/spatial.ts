import { areaHa, type Doc } from '../lib/model.ts';

// The pilot catalogue contains short, counter-clockwise convex CRS84 rings.
// Clip in local longitude/latitude, then use the same area model as enrolment.
type Point = number[];
const side = (a: Point, b: Point, p: Point) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
function vertices(geometry: Doc): Point[] {
    const ring: Point[] = geometry.coordinates[0].slice(0, -1);
    if (
        geometry.type !== 'Polygon' ||
        geometry.coordinates.length !== 1 ||
        ring.length < 3 ||
        !ring.every((p, i) => side(p, ring[(i + 1) % ring.length], ring[(i + 2) % ring.length]) > 0)
    )
        throw Error('Expected a convex pilot parcel.');
    return ring;
}
export function contains(geometry: Doc, point: Point) {
    const ring = vertices(geometry);
    return ring.every((p, i) => side(p, ring[(i + 1) % ring.length], point) >= -1e-13);
}
export function overlapHa(first: Doc, second: Doc) {
    let shape = vertices(first);
    const clip = vertices(second);
    for (const [i, a] of clip.entries()) {
        const b = clip[(i + 1) % clip.length],
            input = shape;
        shape = [];
        for (const [j, p] of input.entries()) {
            const q = input[(j + 1) % input.length],
                u = side(a, b, p),
                v = side(a, b, q);
            if (u >= 0) shape.push(p);
            const inside = u >= 0;
            if (inside !== v >= 0) shape.push(p.map((x, k) => x + ((q[k] - x) * u) / (u - v)));
        }
    }
    if (shape.length < 3) return 0;
    if (!shape.some((p, i) => Math.abs(side(shape[0], p, shape[(i + 1) % shape.length])) > 1e-14)) return 0;
    return areaHa({ coordinates: [[...shape, shape[0]]] }, false);
}
export function intersections(first: Doc[], second: Doc[]) {
    return first.flatMap((a) =>
        second.flatMap((b) => {
            const hectares = overlapHa(a.geometry, b.geometry);
            return hectares ? [{ parcel: a.id, other: b.id, hectares }] : [];
        })
    );
}
