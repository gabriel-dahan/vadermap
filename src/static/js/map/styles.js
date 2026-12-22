// Base styles: builds a complete MapLibre style object (fetched OpenFreeMap style, adjusted) for
// 'plan' | 'sombre' | 'satellite', including everything VaderMap adds on top (via the `extra` argument):
// globe projection, optional terrain, 3D buildings, extra sources/layers.
import * as C from './config.js';

const BUILDINGS_3D = 'building-3d';
const TERRAIN_SOURCE = 'terrain-dem';
const SATELLITE_SOURCE = 'satellite';

const styleCache = new Map(); // url -> Promise<style JSON> (a fresh copy is made for each build)

function fetchStyle(url) {
    if (!styleCache.has(url)) {
        styleCache.set(url, fetch(url).then(r => {
            if (!r.ok) throw new Error(`Style ${url}: HTTP ${r.status}`);
            return r.json();
        }).catch(err => { styleCache.delete(url); throw err; }));
    }
    return styleCache.get(url).then(s => structuredClone(s));
}

const BUILDING_PAINT = {
    plan: null, // keep Liberty's own
    sombre: { 'fill-extrusion-color': 'hsl(0,0%,24%)', 'fill-extrusion-opacity': 0.85 },
    satellite: { 'fill-extrusion-color': 'hsl(0,0%,85%)', 'fill-extrusion-opacity': 0.55 },
};

/** Makes sure a 'building-3d' fill-extrusion layer exists (below the first label), restyled for the style. */
function ensureBuildings3D(style, name) {
    let layer = style.layers.find(l => l.id === BUILDINGS_3D);
    if (!layer) {
        layer = {
            id: BUILDINGS_3D, type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building',
            minzoom: 14, filter: ['!', ['has', 'hide_3d']],
            paint: {
                'fill-extrusion-base': ['get', 'render_min_height'],
                'fill-extrusion-height': ['get', 'render_height'],
            },
        };
        const firstSymbol = style.layers.findIndex(l => l.type === 'symbol');
        style.layers.splice(firstSymbol < 0 ? style.layers.length : firstSymbol, 0, layer);
    }
    Object.assign(layer.paint ??= {}, BUILDING_PAINT[name] ?? {});
    return layer;
}

/** Liberty's roads and labels over the imagery: no background/fills/buildings/hillshade, readable labels. */
function toHybrid(style) {
    style.layers = style.layers.filter(l => !['background', 'fill', 'raster'].includes(l.type));
    // The imagery already shows tunnels, rails and so on: keep roads, boundaries and labels only.
    style.layers = style.layers.filter(l => !/^tunnel_|hatching|^road_(major|transit)_rail/.test(l.id));
    for (const l of style.layers) {
        if (l.type === 'symbol' && l.layout?.['text-field']) {
            l.paint = { ...l.paint, 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.75)', 'text-halo-width': 1.5 };
        }
    }
    style.sources[SATELLITE_SOURCE] = {
        type: 'raster', tiles: C.SATELLITE.tiles, tileSize: C.SATELLITE.tileSize,
        maxzoom: C.SATELLITE.maxzoom, attribution: C.SATELLITE.attribution,
    };
    style.layers.unshift({ id: SATELLITE_SOURCE, type: 'raster', source: SATELLITE_SOURCE });
}

export function terrainSource() {
    return {
        type: 'raster-dem', tiles: C.TERRAIN.tiles, encoding: C.TERRAIN.encoding,
        tileSize: C.TERRAIN.tileSize, maxzoom: C.TERRAIN.maxzoom, attribution: C.TERRAIN.attribution,
    };
}

export const TERRAIN_SOURCE_ID = TERRAIN_SOURCE;
export const BUILDINGS_3D_LAYER = BUILDINGS_3D;

/**
 * @param {'plan'|'sombre'|'satellite'} name
 * @param {{threeD: boolean, terrain: boolean, sources?: object, layers?: object[]}} opts
 *   threeD: 3D buildings visible; terrain: add the DEM + terrain; sources/layers: appended on top (VaderMap's own)
 */
export async function buildStyle(name, { threeD, terrain, sources = {}, layers = [] }) {
    const style = await fetchStyle(C.STYLE_URLS[name]);
    if (name === 'satellite') toHybrid(style);
    ensureBuildings3D(style, name).layout = { visibility: threeD ? 'visible' : 'none' };

    style.projection = { type: 'globe' };
    if (terrain) {
        style.sources[TERRAIN_SOURCE] = terrainSource();
        style.terrain = { source: TERRAIN_SOURCE, exaggeration: C.TERRAIN.exaggeration };
    }
    Object.assign(style.sources, sources);
    style.layers.push(...layers);
    return style;
}

// ---------------------------------------------------------------------------------------------- cluster badges
// Clusters are drawn as images (generated on demand through the map's 'styleimagemissing' event): a stepped
// "pixel" tile with the count in the display font (Silkscreen), which the style's glyph server does not have.
//  - "to flash" (dark = 1: holds an unclaimed, obtainable invader): neon violet tile, cyan rim, glow.
//  - "done" (dark = 0): neutral tile (light on Plan/Satellite, slate on Sombre), no glow.

export const CLUSTER_IMAGE_PREFIX = 'vm-cluster-';
const CLUSTER_IMAGE_RE = /^vm-cluster-([01])-(\d+)$/;

/** Image id expression of the cluster layer: vm-cluster-<dark>-<count>. */
export const CLUSTER_IMAGE_EXPR = ['concat', CLUSTER_IMAGE_PREFIX, ['to-string', ['get', 'dark']], '-',
    ['to-string', ['get', 'point_count']]];

const CLUSTER_THEME = {
    todo: { fill: ['#9476ff', '#5b37e6'], rim: '#22e5ff', text: '#ffffff', glow: 'rgba(124, 89, 250, 0.95)', shade: 'rgba(20, 8, 60, 0.55)' },
    doneLight: { fill: ['#ffffff', '#e4e7ef'], rim: 'rgba(25, 30, 45, 0.55)', text: '#2b3140', glow: 'rgba(0, 0, 0, 0.35)', shade: null },
    doneDark: { fill: ['#363d4f', '#262c3a'], rim: 'rgba(200, 208, 222, 0.55)', text: '#dfe4ee', glow: 'rgba(0, 0, 0, 0.5)', shade: null },
};

function steppedPath(g, x, y, w, h, s) {
    g.beginPath();
    g.moveTo(x + 2 * s, y);
    g.lineTo(x + w - 2 * s, y); g.lineTo(x + w - 2 * s, y + s); g.lineTo(x + w - s, y + s);
    g.lineTo(x + w - s, y + 2 * s); g.lineTo(x + w, y + 2 * s);
    g.lineTo(x + w, y + h - 2 * s); g.lineTo(x + w - s, y + h - 2 * s); g.lineTo(x + w - s, y + h - s);
    g.lineTo(x + w - 2 * s, y + h - s); g.lineTo(x + w - 2 * s, y + h);
    g.lineTo(x + 2 * s, y + h); g.lineTo(x + 2 * s, y + h - s); g.lineTo(x + s, y + h - s);
    g.lineTo(x + s, y + h - 2 * s); g.lineTo(x, y + h - 2 * s);
    g.lineTo(x, y + 2 * s); g.lineTo(x + s, y + 2 * s); g.lineTo(x + s, y + s); g.lineTo(x + 2 * s, y + s);
    g.closePath();
}

/**
 * Draws the cluster badge for an image id (vm-cluster-<dark>-<count>), or returns null for another id.
 * @param {string} id
 * @param {'plan'|'sombre'|'satellite'} baseStyle
 * @param {number} ratio devicePixelRatio
 * @param {string} font CSS font family of the count
 */
export function clusterImage(id, baseStyle, ratio, font) {
    const m = CLUSTER_IMAGE_RE.exec(id);
    if (!m) return null;
    const todo = m[1] === '1';
    const count = Number(m[2]);
    const theme = todo ? CLUSTER_THEME.todo : (baseStyle === 'sombre' ? CLUSTER_THEME.doneDark : CLUSTER_THEME.doneLight);
    const label = count >= 10000 ? `${Math.floor(count / 1000)}k` : String(count);
    const size = label.length <= 1 ? 30 : label.length === 2 ? 34 : label.length === 3 ? 40 : 46; // css px
    const margin = 8;                                                                              // room for the glow
    const total = size + 2 * margin;
    const px = Math.round(total * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const step = 3;

    // glow / drop shadow
    g.save();
    g.shadowColor = theme.glow;
    g.shadowBlur = todo ? 9 : 4;
    g.shadowOffsetY = todo ? 0 : 1;
    steppedPath(g, margin, margin, size, size, step);
    g.fillStyle = theme.fill[1];
    g.fill();
    g.restore();

    // body
    const grad = g.createLinearGradient(0, margin, 0, margin + size);
    grad.addColorStop(0, theme.fill[0]);
    grad.addColorStop(1, theme.fill[1]);
    steppedPath(g, margin, margin, size, size, step);
    g.fillStyle = grad;
    g.fill();

    // rim (inside the tile)
    steppedPath(g, margin + 1, margin + 1, size - 2, size - 2, step);
    g.lineWidth = 2;
    g.strokeStyle = theme.rim;
    g.stroke();

    // count
    const fontSize = label.length >= 4 ? 11 : label.length === 3 ? 12 : 13;
    g.font = `700 ${fontSize}px ${font}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (theme.shade) {
        g.fillStyle = theme.shade;
        g.fillText(label, total / 2, total / 2 + 1.5);
    }
    g.fillStyle = theme.text;
    g.fillText(label, total / 2, total / 2 + 0.5);
    return { data: g.getImageData(0, 0, px, px), pixelRatio: ratio };
}

// ---------------------------------------------------------------------------------------------- route stop badges
// Numbered stops of the walking route: a round violet badge with the number in the display font, generated on
// demand through 'styleimagemissing' like the cluster badges (vm-stop-<n>). Waypoints (stops I had already flashed,
// kept in the shared path) get a greyed variant: vm-stop-w<n>.

export const STOP_IMAGE_PREFIX = 'vm-stop-';
export const STOP_WAYPOINT_TAG = 'w';
const STOP_IMAGE_RE = /^vm-stop-(w?)(\d{1,2})$/;
const STOP_COLORS = { stop: ['#9476ff', '#6a45f0', 'rgba(20, 8, 60, 0.55)'], waypoint: ['#a4abb9', '#6b7385', 'rgba(20, 24, 40, 0.45)'] };

/** Draws the badge for an image id (vm-stop-<n> / vm-stop-w<n>), or returns null for another id. */
export function stopImage(id, ratio, font) {
    const m = STOP_IMAGE_RE.exec(id);
    if (!m) return null;
    const label = m[2];
    const [top, bottom, shadow] = m[1] ? STOP_COLORS.waypoint : STOP_COLORS.stop;
    const size = 24, margin = 6, total = size + 2 * margin;
    const px = Math.round(total * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const c = total / 2;
    g.save();
    g.shadowColor = shadow;
    g.shadowBlur = 5;
    g.shadowOffsetY = 1.5;
    g.beginPath();
    g.arc(c, c, size / 2, 0, Math.PI * 2);
    g.fillStyle = bottom;
    g.fill();
    g.restore();
    const grad = g.createLinearGradient(0, margin, 0, margin + size);
    grad.addColorStop(0, top);
    grad.addColorStop(1, bottom);
    g.beginPath();
    g.arc(c, c, size / 2, 0, Math.PI * 2);
    g.fillStyle = grad;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#ffffff';
    g.stroke();
    g.font = `700 ${label.length > 1 ? 11 : 13}px ${font}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.fillText(label, c, c + 0.5);
    return { data: g.getImageData(0, 0, px, px), pixelRatio: ratio };
}

// ---------------------------------------------------------------------------------------------- favourite heart
// Small neon-pink pixel heart (dark outline, so it reads on the light, dark and satellite maps) drawn on the top-left
// corner of the icons of the favourites. Static image: registered with the others (vadermap.js _registerImages).

export const FAV_IMAGE = 'vm-fav-heart';

/** 9x7 pixel heart. */
const HEART_PIXELS = [
    '.111.111.',
    '111111111',
    '111111111',
    '.1111111.',
    '..11111..',
    '...111...',
    '....1....',
];

export function favImage(ratio) {
    const cols = 9, rows = 7, cell = 1.6, margin = 4;
    const w = Math.ceil(cols * cell + 2 * margin), h = Math.ceil(rows * cell + 2 * margin);
    const total = Math.max(w, h);
    const px = Math.round(total * ratio);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    const x0 = (total - cols * cell) / 2, y0 = (total - rows * cell) / 2;
    const draw = (fill, grow) => {
        g.fillStyle = fill;
        HEART_PIXELS.forEach((row, y) => [...row].forEach((c, x) => {
            if (c !== '.') g.fillRect(x0 + x * cell - grow, y0 + y * cell - grow, cell + 2 * grow, cell + 2 * grow);
        }));
    };
    g.shadowColor = 'rgba(255, 92, 200, 0.7)';
    g.shadowBlur = 3;
    draw('#1a0b18', 1.1);          // dark outline
    g.shadowBlur = 0;
    draw('#ff5cc8', 0);
    g.fillStyle = '#ffd3f0';
    g.fillRect(x0 + 1 * cell, y0 + 1 * cell, cell, cell);
    return { data: g.getImageData(0, 0, px, px), pixelRatio: ratio };
}
