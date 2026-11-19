// Small geodesic helpers (no dependency).

const EARTH_RADIUS = 6371000; // metres, same as Leaflet's L.CRS.Earth.R used by L.circle

/** Closed ring [[lng, lat], ...] approximating a circle of `radius` metres around (lat, lng). */
export function circleRing(lat, lng, radius, steps = 64) {
    const φ1 = lat * Math.PI / 180;
    const λ1 = lng * Math.PI / 180;
    const δ = radius / EARTH_RADIUS;
    const ring = [];
    for (let i = 0; i <= steps; i++) {
        const θ = (i % steps) / steps * 2 * Math.PI;
        const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
        const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
        ring.push([λ2 * 180 / Math.PI, φ2 * 180 / Math.PI]);
    }
    return ring;
}

/** [[west, south], [east, north]] of a ring. */
export function ringBounds(ring) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const [x, y] of ring) {
        w = Math.min(w, x); e = Math.max(e, x);
        s = Math.min(s, y); n = Math.max(n, y);
    }
    return [[w, s], [e, n]];
}
