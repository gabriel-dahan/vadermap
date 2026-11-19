// Map constants: the single place for style, view, zoom levels and sizes.
//
// ZOOM UNITS: MapLibre uses 512px tiles, Leaflet used 256px tiles, so MapLibre zoom = Leaflet zoom - 1.
// Every zoom below is in MapLibre units; the Leaflet equivalent is given in comments.
import { isIOS } from '../utils.js';

/** Keyless vector base maps (OpenFreeMap); their sources carry the OpenFreeMap/OpenMapTiles/OSM attribution. */
export const LIBERTY_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DARK_URL = 'https://tiles.openfreemap.org/styles/dark';
/** Base maps (see styles.js): plan = Liberty, sombre = OpenFreeMap dark, satellite = Esri imagery + Liberty roads/labels. */
export const BASE_STYLES = ['plan', 'sombre', 'satellite'];
export const STYLE_URLS = { plan: LIBERTY_URL, sombre: DARK_URL, satellite: LIBERTY_URL };
/** Esri World Imagery (keyless, light non-commercial use; remove the satellite entry to drop it). */
export const SATELLITE = {
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    tileSize: 256,
    maxzoom: 19,
    attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
};
/** AWS Open Data Terrain Tiles (keyless). */
export const TERRAIN = {
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    encoding: 'terrarium',
    tileSize: 256,
    maxzoom: 15,
    exaggeration: 1.2,
    attribution: 'Terrain © Mapzen, AWS Open Data',
};
/** Camera pitch of the 3D mode (degrees). */
export const PITCH_3D = 60;
/** Terrain is only enabled when the viewport is wider than this (px): heavy 3D stays off on small screens. */
export const TERRAIN_MIN_WIDTH = 640;
/** Viewport width (px) up to which the attribution control starts collapsed. */
export const COMPACT_ATTRIBUTION_MAX_WIDTH = 640;
export const STORAGE_BASE_STYLE = 'vadermap.baseStyle';
export const STORAGE_3D = 'vadermap.3d';
/** Glyphs used by our own text layers (cluster counts); must exist on the style's glyph server. */
export const CLUSTER_FONT = ['Noto Sans Bold'];

/** MapLibre zoom = Leaflet zoom - LEAFLET_ZOOM_OFFSET (the e2e test hook speaks Leaflet units). */
export const LEAFLET_ZOOM_OFFSET = 1;

export const INITIAL_CENTER = [2.7, 46.8]; // [lng, lat]
export const INITIAL_ZOOM = 2;             // Leaflet 3
export const MAX_ZOOM = 19;                // Leaflet 20 (was 18: vector tiles stay sharp when overzoomed)
/** Highest zoom at which invaders are clustered: unclustered from MapLibre 17 = Leaflet 18. */
export const CLUSTER_MAX_ZOOM = 16;
/** Zoom used to show one invader (deep link, opening a clustered invader's popup). */
export const INVADER_ZOOM = 18;            // Leaflet 19
/** Zoom cap when fitting the geolocation accuracy circle (old Leaflet maxZoom 18). */
export const GEOLOC_FIT_MAX_ZOOM = 17;
/** Camera moves are animated only below this zoom change (Leaflet's zoomAnimationThreshold), else they jump. */
export const ANIMATE_MAX_ZOOM_DELTA = 4;
/**
 * Cluster radius in screen pixels. leaflet.markercluster's default maxClusterRadius is 80px at 256px tiles;
 * MapLibre's clusterRadius is also in screen pixels at the same ground resolution (zoom offset applied), so 80.
 */
export const CLUSTER_RADIUS = 80;

/**
 * Like Leaflet's maxBounds: no panning off the world. Longitudes stop just short of ±180: a span of exactly
 * 360° is normalised to an empty box and crashes MapLibre 5.24 when the map is created.
 * (The map uses the globe projection: bounds are still honoured in the flat mercator view.)
 */
export const MAX_BOUNDS = [[-179.9999, -85.051129], [179.9999, 85.051129]];

const IOS = isIOS();
export const ICON_SIZE = IOS ? 35 : 40;    // invader icons, px
export const POINTER_SIZE = IOS ? 10 : 15; // geolocation pointer, px
export const CLUSTER_DIAMETER = 30;        // px, border included

/** Leaflet's default L.circle style, for the geolocation accuracy circle. */
export const ACCURACY_CIRCLE = { color: '#3388ff', width: 3, fillOpacity: 0.2, steps: 64 };

/** Add gesture on touch screens: long-press duration and allowed finger drift. */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_TOLERANCE_PX = 10;
