# VaderMap — Roadmap: new map engine & redesign

Goal: replace Leaflet with a modern WebGL map (rotation, 3D, terrain, globe), restyle the map overlay,
the modals and every page — while keeping **all** existing features. Everything free, no API key.

## Decisions (2026-11-19)

- **Visual direction:** arcade-modern — clean floating translucent panels, bottom sheets on mobile,
  Space Invaders touches (pixel font for titles/counters, neon accents per state, invader icons).
- **Satellite:** yes, Esri World Imagery (keyless; light non-commercial use, attribution shown; removable in one line).
- **Extras:** search bar, compass follow mode, walking routes, street-level photos (Panoramax).
- **Adding an invader:** long-press (mobile) / right-click (desktop) instead of a single tap.
- **Workflow:** each phase is split across several agents with a model sized to the task; work happens on
  `main`, no branches, nothing is committed by the assistant (the owner commits).

## Stack (all keyless)

| Need | Choice |
|---|---|
| Map engine | MapLibre GL JS 5.x (pinned CDN + SRI, native ES modules, no build step) |
| Base map | OpenFreeMap vector tiles — "Liberty" (Plan, has 3D buildings) + dark style (Sombre). Fallback: self-hosted Protomaps PMTiles extract behind Caddy |
| Satellite | Esri World Imagery raster |
| Terrain | AWS Open Data Terrain Tiles (terrarium encoding) |
| Search | Local lookup for invader IDs (`PA_123`) + Photon (komoot) for places (Nominatim forbids autocomplete) |
| Walking routes | Valhalla on FOSSGIS (`valhalla1.openstreetmap.de`, pedestrian + `optimized_route`), proxied by a new `/api/route` with cache + rate limit |
| Street-level | Panoramax (coverage vector tiles + `@panoramax/web-viewer`), mostly France |

Code: `src/static/mapping.js` is split into ES modules under `src/static/js/`. jQuery + bootstrap-select are
removed (only used by the filter select). Bootstrap 5.3 stays, re-themed through its CSS variables.

## Feature-parity checklist (each item is covered by an e2e test)

- [x] 8 marker icons (4 states × claimed-by-me), smaller on iOS
- [x] Clusters: count, dark when it contains an unclaimed invader that is not broken/inexistent, unclustered from (Leaflet) zoom 18
- [x] Popup: CITY_ID or "Non nommé", #N, image lazy-loaded, click name → rename (per-city max id, LIL_0 special case), "Informations" button
- [x] Fiche d'identité: image, Marquer / Ne plus marquer, Favori (disabled placeholder), Supprimer (owner or privileges ≥ 1), comment add/edit, date + relative time, coordinates + copy, status + change status, users list → profiles
- [x] Nested confirms: change state, comment, delete (closes the fiche too)
- [x] Add invader: city select (default PA) + id, validation; existing id → offer to move it
- [x] Filters: claimed/unclaimed; Bon état/Abîmés/Détruits/Introuvables; Favoris — OR inside a group, AND across groups
- [x] Geolocation: pointer + accuracy circle, fit on first fix (not on deep link), "Centrer", disabled + "Localisation impossible." popover when denied
- [x] Deep link `/map?lat=&lng=`: zoom 19, open popup, URL cleaned (used by profile + stats logs)
- [x] Top banner: logo → home, username → profile, count (mine/total)
- [x] Theme from user setting, patch-note modal on first visit, map attribution
- [x] Other pages: home (users, privilege star), profile (grid, search, mark / change state / see on map, by-city table), stats (cumulative chart, paginated logs), login/signup/settings, admin untouched

## Phases

- [x] **Phase 0 — Safety net:** Playwright e2e tests (`tests/e2e/`, marker `e2e`, `make e2e`, excluded from `make test`/deploy) covering the checklist, green on the current Leaflet site. Map interactions go through a `window.vaderMapTest` hook that every engine implements.
- [x] **Phase 1 — Engine swap:** MapLibre + OpenFreeMap, current UI kept, `mapping.js` split into modules, long-press/right-click to add. Shippable alone.
- [x] **Phase 2 — 3D & navigation:** rotate/pitch, compass/reset-north, 2D/3D toggle, 3D buildings, terrain, globe at low zoom, Plan/Sombre/Satellite switcher, style follows theme, compass follow mode (iOS permission on tap). Invaders stay upright when pitched.
- [x] **Phase 3 — Map redesign:** design tokens (`theme.css` → `--bs-*`), new top bar (logo, user, count, search), right control column, filter chips, new popup, fiche as side panel (desktop) / bottom sheet (mobile), stack-based dialog manager, toasts instead of `alert()`.
- [x] **Phase 4 — Site-wide restyle:** home, profile, stats (Plotly themed), login/signup/settings, patch note; remove jQuery + bootstrap-select.
- [x] **Phase 5 — Extras:** walking routes (`/api/route` + Valhalla), Panoramax street-level photos.

## Bugs to fix along the way

- [x] Stored XSS: comments and user names injected with `innerHTML` (old `mapping.js:1090`, `:1052`)
- [x] "Aucun utilisateur" never shown (compares the function, old `mapping.js:1059`)
- [x] `mapping.js` loaded twice when the patch note shows (`root.html:48` + page) → redeclaration error
- [x] Cluster font size: `count > 999` branch unreachable (old `mapping.js:783`)
- [x] Copy button uses deprecated `execCommand` → Clipboard API, coordinates selectable (global `user-select: none` still to revisit in Phase 3)

## Status & follow-ups (2026-11-19)

Phase 0 + 1 done: Leaflet removed, MapLibre GL JS 5.24.0 + OpenFreeMap Liberty, `mapping.js` deleted and split into
`src/static/js/` (`api.js`, `utils.js`, `ui/modals.js`, `invader/{dialogs,icons}.js`, `map/{config,vadermap,gestures,geo,testhook}.js`,
`pages/map.js`). `make test` 12 passed, `make e2e` 124 passed. Map constants live in `src/static/js/map/config.js`.

Also fixed in Phase 1: stale top-bar count, orphaned popups after rename/delete, nested "Valider" + modal fade races,
`/api/map/?` URL, stats logs escaping.

- [x] Speed up e2e: pytest-xdist (`make e2e`, 4 workers, own DB + server each), login once per worker via `storage_state`, no fixed sleeps; `make e2e-serial` for debugging
- [x] Compact attribution collapsed on small screens (Phase 3)
- [x] Re-register invader images on style switch and devicePixelRatio change (Phase 2)
- [x] Bootstrap modal fade races gone (native `<dialog>` engine)
- [ ] Decide: test hook `window.vaderMapTest` is shipped in production (harmless, could be gated)
- [ ] Decide: any user sees "Supprimer" on an invader nobody has claimed (current behaviour kept)
- [ ] Decide: add dialog rejects an empty id instead of creating an unnamed invader (current behaviour kept)
- [x] Cleanup: dead Leaflet-era rules removed (map.css rewritten in Phase 3)

Phase 2 done (2026-11-19): `map/styles.js` (Plan = Liberty, Sombre = OpenFreeMap dark + 3D buildings layer,
Satellite = Esri + Liberty labels), 3D toggle (pitch 60, buildings, AWS terrain on > 640px), globe projection,
upright symbols, `map/controls.js` (compass, 2D/3D, layers, follow mode, zoom on desktop), `map/heading.js`
(iOS `webkitCompassHeading` + permission on tap, `deviceorientationabsolute`, GPS fallback). e2e 128 passed.
Phase 5 backend done: `POST /api/route` (`src/routing.py`, Valhalla FOSSGIS pedestrian, cache 24 h, 20 req/min/user).

- [ ] Manual check on real phones: compass follow mode (iOS permission prompt, Android), GPS-heading fallback while walking

Phase 3 (2026-11-20): overlay done — `theme.css` design system (tones, buttons, chips, badges, menus),
`base.css` (Inter body, no global `user-select: none`), compact top bar + score, `map/search.js` (invader IDs + Photon),
`map/filters.js` (chips, jQuery gone from the map), restyled controls (layers menu with previews, 3D switch),
popup card, stepped-corner clusters. Dialogs redone: native `<dialog>` stack (`ui/modals.js`), fiche docked right on desktop (non-modal, `html[data-vm-panel]`),
bottom sheets on mobile (swipe down, keyboard-aware), state cards, inline field errors, toasts.
Phase 4 done: shared page shell (`pages.css`, `_auth_form.html`), home/profile/stats/auth restyled, jQuery +
bootstrap-select removed, fake `href` buttons → real links. Logo kept as the original plain invader + "VaderMap" (mono).

- [x] Final step (solo, nothing else running): e2e speed-up (xdist, `storage_state` login, no fixed sleeps), then fix
      `tests/e2e/ui.py` + page/dialog tests for the new markup, one full `make e2e` + `make test`
- [ ] Manual check: real Photon results and the phone keyboard with the search panel
- [x] `CLUSTER_FONT` in `map/config.js` unused since Phase 3 (removed)

Phase 5 done (2026-11-20): `map/routing.js` (popup "Ajouter à l'itinéraire", route tray, optimise, start from my
position, route line + numbered stops, 10-point limit, sessionStorage), `map/streetview.js` (Panoramax coverage
layer in the layers menu, nearest-photo viewer `@panoramax/web-viewer@5.3.1` lazy-loaded, cone marker, fallback image).
Map overlay makes room for the docked fiche (`html[data-vm-panel]`, `setDock`).

- [ ] Panoramax viewer chrome stays light in dark mode; coverage tiles heavy in dense Paris at z15+
- [ ] Route: drag-and-drop reordering (only ↑/↓ today)

Final step done (2026-11-20): `make e2e` runs on 4 xdist workers (`E2E_WORKERS`, ~3.5 min vs ~6.5 min serial),
`make e2e-serial` kept. External services aborted by default (`ui.EXTERNAL_URL_RE`), CDN assets memory-cached.
133 e2e + 14 unit green. App fixes found by the suite in `map/vadermap.js`: `load` event that never fired
(repaint nudge), `set3D()` resolving early, popup nudge cancelling the 2D/3D ease.

## Risks

- OpenFreeMap / FOSSGIS have no SLA → self-host fallback, cache routes.
- Esri imagery terms (light, non-commercial).
- 3D buildings/terrain heavy on old phones → off by default on small screens.
