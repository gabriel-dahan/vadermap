// window.vaderMapTest: the engine-agnostic hook used by the e2e tests (contract: tests/e2e/conftest.py).
// Zooms are exchanged in LEAFLET units (MapLibre zoom + LEAFLET_ZOOM_OFFSET).
// Beyond the contract of tests/e2e/conftest.py (MapLibre only): baseStyle() -> 'plan'|'sombre'|'satellite', is3D() -> boolean.
import { LEAFLET_ZOOM_OFFSET } from './config.js';
import { iconFile } from '../invader/icons.js';

const POPUP_SELECTOR = '.maplibregl-popup .name-change-btn';
const ADD_DIALOG_SELECTOR = '#modal0.show';

async function waitFor(predicate, timeout = 5000) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeout) throw new Error('vaderMapTest: timeout');
        await new Promise(r => setTimeout(r, 25));
    }
}

/** Installs window.vaderMapTest for `vaderMap`; returns {resolveReady, rejectReady}. */
export function installTestHook(vaderMap) {
    let resolveReady, rejectReady;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    ready.catch(() => {}); // tests await `ready` themselves

    const findShown = (lat, lng) => vaderMap.filtered.find(i => i.lat === lat && i.lng === lng);

    window.vaderMapTest = {
        ready,

        async setView(lat, lng, zoom) {
            vaderMap.map.jumpTo({ center: [lng, lat], zoom: zoom - LEAFLET_ZOOM_OFFSET });
            await vaderMap.waitIdle();
        },

        getView() {
            const map = vaderMap.map;
            const c = map.getCenter();
            return {
                lat: c.lat, lng: c.lng, zoom: map.getZoom() + LEAFLET_ZOOM_OFFSET,
                bearing: map.getBearing(), pitch: map.getPitch(),
            };
        },

        invaders() {
            return vaderMap.filtered.map(inv => {
                const claimed = vaderMap.hasInvader(inv);
                return {
                    id: inv.id, full_id: inv.full_id, lat: inv.lat, lng: inv.lng, state: inv.state,
                    claimed, favorite: vaderMap.isFavorite(inv), icon: iconFile(inv.state, claimed),
                };
            });
        },

        clusters() {
            return vaderMap.renderedClusters();
        },

        async openPopup(lat, lng) {
            const invader = findShown(lat, lng);
            if (!invader) throw new Error(`vaderMapTest: no invader at ${lat},${lng}`);
            await vaderMap.revealInvader(invader);
            await waitFor(() => document.querySelector(POPUP_SELECTOR));
        },

        async triggerAdd(lat, lng) {
            // The desktop gesture: a right-click (map 'contextmenu') at exactly that position.
            const lngLat = new maplibregl.LngLat(lng, lat);
            vaderMap.map.fire('contextmenu', { lngLat, point: vaderMap.map.project(lngLat), originalEvent: null });
            await waitFor(() => document.querySelector(ADD_DIALOG_SELECTOR));
        },

        baseStyle() { return vaderMap.getBaseStyle(); },

        is3D() { return vaderMap.is3D(); },

        userPosition() {
            const p = vaderMap.position;
            return p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy } : null;
        },
    };

    return { resolveReady, rejectReady };
}
