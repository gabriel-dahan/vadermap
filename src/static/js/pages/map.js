// Entry point of the /map page.
import { VaderMap } from '../map/vadermap.js';
import { installTestHook } from '../map/testhook.js';
import { MapControls } from '../map/controls.js';
import { FilterChips } from '../map/filters.js';
import { MapSearch } from '../map/search.js';

const params = new URLSearchParams(window.location.search);
const deepLat = params.get('lat');
const deepLng = params.get('lng');
const deepLink = Boolean(deepLat && deepLng);

// A deep link (/map?lat=&lng=, from the profile and stats pages) must not be overridden by the geolocation fit.
const vaderMap = new VaderMap('map', { fitToPosition: !deepLink });
window.vaderMap = vaderMap;
const hook = installTestHook(vaderMap);

// Keep MapLibre's bottom controls (attribution) above the floating bottom bar, and expose the bars' heights
// to CSS (--map-top-bar-offset / --map-bottom-bar-offset) so other overlays can avoid them.
const root = document.documentElement;
const topBar = document.getElementById('map-topbar');
const bottomBar = document.getElementById('map-bottom-bar');
const syncOffsets = () => {
    if (bottomBar) {
        const offset = window.innerHeight - bottomBar.getBoundingClientRect().top;
        root.style.setProperty('--map-bottom-bar-offset', `${Math.max(0, Math.round(offset))}px`);
    }
    if (topBar) root.style.setProperty('--map-top-bar-offset', `${Math.round(topBar.getBoundingClientRect().bottom)}px`);
};
if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(syncOffsets);
    for (const el of [topBar, bottomBar]) if (el) ro.observe(el);
}
window.addEventListener('resize', syncOffsets);
syncOffsets();

document.getElementById('center-to-pos').addEventListener('click', () => vaderMap.centerToPosition());

(async () => {
    try {
        await vaderMap.init();
        window.vaderMapControls = new MapControls(vaderMap, document.getElementById('map-controls'));
        window.vaderMapFilters = new FilterChips(vaderMap, document.getElementById('map-filters'));
        window.vaderMapSearch = new MapSearch(vaderMap, document.getElementById('map-search'));
        syncOffsets();
        if (deepLink) {
            await vaderMap.showInvaderAt(parseFloat(deepLat), parseFloat(deepLng));
            history.pushState({}, document.title, window.location.pathname);
        }
        await vaderMap.waitIdle();
        hook.resolveReady();
    } catch (err) {
        hook.rejectReady(err);
        throw err;
    }
})();
