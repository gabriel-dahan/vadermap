// Entry point of the /map page.
import { VaderMap } from '../map/vadermap.js';
import { installTestHook } from '../map/testhook.js';
import { MapControls } from '../map/controls.js';
import { FilterChips } from '../map/filters.js';
import { MapSearch } from '../map/search.js';
import { RoutePlanner } from '../map/routing.js';
import { RouteNavigator } from '../map/navigation.js';
import { StreetView } from '../map/streetview.js';

const params = new URLSearchParams(window.location.search);
const deepLat = params.get('lat');
const deepLng = params.get('lng');
const deepLink = Boolean(deepLat && deepLng);
const routeToken = params.get('route'); // shared route link: /map?route=<token>

// A deep link (/map?lat=&lng=, from the profile and stats pages) must not be overridden by the geolocation fit.
const vaderMap = new VaderMap('map', { fitToPosition: !deepLink });
window.vaderMap = vaderMap;
// Extras declare their map layers before the map is created (they live in the style, see VaderMap.registerOverlay).
const routePlanner = new RoutePlanner(vaderMap);
const streetView = new StreetView(vaderMap);
window.vaderMapRoute = routePlanner;
window.vaderMapStreetView = streetView;
const routeNav = new RouteNavigator(vaderMap, routePlanner, {
    search: () => window.vaderMapSearch, controls: () => window.vaderMapControls,
});
window.vaderMapNav = routeNav;
const hook = installTestHook(vaderMap);

// Keep MapLibre's bottom controls (attribution) above the floating bottom bar, and expose the bars' heights
// to CSS (--map-top-bar-offset / --map-bottom-bar-offset) so other overlays can avoid them.
const root = document.documentElement;
const topBar = document.getElementById('map-topbar');
const bottomBar = document.getElementById('map-bottom-bar');
const BOTTOM_PANELS = ['route-tray', 'streetview', 'nav-card'];
const TOP_PANELS = ['nav-banner', 'nav-resume'];
const syncOffsets = () => {
    if (bottomBar) {
        const offset = window.innerHeight - bottomBar.getBoundingClientRect().top;
        root.style.setProperty('--map-bottom-bar-offset', `${Math.max(0, Math.round(offset))}px`);
    }
    // Bottom stack: bar + route tray + street-photo sheet + navigation card (full-width ones sit on top of each other
    // on phones). --map-stack-offset keeps the control column and the attribution clear of all of them.
    let stack = parseFloat(root.style.getPropertyValue('--map-bottom-bar-offset')) || 0;
    for (const id of BOTTOM_PANELS) {
        const el = document.getElementById(id);
        if (!el || el.hidden) continue;
        const r = el.getBoundingClientRect();
        if (r.width > window.innerWidth * 0.6 && getComputedStyle(el).visibility !== 'hidden') {
            stack = Math.max(stack, window.innerHeight - r.top);
        }
    }
    root.style.setProperty('--map-stack-offset', `${Math.round(stack)}px`);
    // Top: the bar, then the navigation banner under it (--map-nav-top places the banner, --map-top-bar-offset is
    // what the other overlays avoid).
    if (topBar) {
        let top = topBar.getBoundingClientRect().bottom;
        root.style.setProperty('--map-nav-top', `${Math.round(top)}px`);
        for (const id of TOP_PANELS) {
            const el = document.getElementById(id);
            if (el && !el.hidden) top = Math.max(top, el.getBoundingClientRect().bottom);
        }
        root.style.setProperty('--map-top-bar-offset', `${Math.round(top)}px`);
    }
};
if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(syncOffsets);
    for (const el of [topBar, bottomBar]) if (el) ro.observe(el);
    // the tray and the sheet change size and visibility: observe them too
    for (const id of [...BOTTOM_PANELS, ...TOP_PANELS]) {
        const el = document.getElementById(id);
        if (!el) continue;
        ro.observe(el);
        new MutationObserver(syncOffsets).observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
}
window.addEventListener('resize', syncOffsets);
syncOffsets();

// While the fiche is docked on the right (html[data-vm-panel], desktop), the overlay makes room in CSS
// (--map-dock, map.css) and the camera padding follows so centring and fitBounds use the visible part of the map.
const syncDock = () => {
    const dock = parseFloat(getComputedStyle(root).getPropertyValue('--map-dock')) || 0;
    vaderMap.setDock(dock);
};
new MutationObserver(syncDock).observe(root, { attributes: true, attributeFilter: ['data-vm-panel'] });
window.addEventListener('resize', syncDock);

document.getElementById('center-to-pos').addEventListener('click', () => vaderMap.centerToPosition());

(async () => {
    try {
        await vaderMap.init();
        routePlanner.attach();
        streetView.attach();
        routeNav.attach();
        window.vaderMapControls = new MapControls(vaderMap, document.getElementById('map-controls'), {
            route: routePlanner, streetview: streetView,
        });
        syncDock();
        window.vaderMapFilters = new FilterChips(vaderMap, document.getElementById('map-filters'));
        window.vaderMapSearch = new MapSearch(vaderMap, document.getElementById('map-search'));
        syncOffsets();
        if (deepLink) {
            await vaderMap.showInvaderAt(parseFloat(deepLat), parseFloat(deepLng));
            history.pushState({}, document.title, window.location.pathname);
        }
        // Named routes: a shared link opens (joins) that route; otherwise the last active one reopens.
        if (routeToken) {
            const url = new URL(window.location.href);
            url.searchParams.delete('route');
            history.replaceState(history.state, document.title, url.pathname + url.search + url.hash);
            await routePlanner.openRoute(routeToken);
        } else {
            await routePlanner.restore();
        }
        routeNav.restoreState(); // "Reprendre le suivi" when the followed route reopened
        await vaderMap.waitIdle();
        hook.resolveReady();
    } catch (err) {
        hook.rejectReady(err);
        throw err;
    }
})();
