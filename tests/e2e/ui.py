"""Every CSS selector and UI-specific interaction of the VaderMap e2e suite lives here.

Tests call these helpers and assert on user-visible French text / behaviour. When the interface changes
(new popup, new dialogs, filter chips, side panel...) only this module needs to be updated.

Sections: network/hermetic helpers, login & navigation, map test hook wrappers, map popup, modal dialogs,
fiche d'identité, add dialog, filters, banner/centre button, profile page, stats page, theme.
"""
from __future__ import annotations

import re
import time

try:  # keeps `pytest` (no browser) collectable when Playwright is not installed
    from playwright.sync_api import expect
except ImportError:  # pragma: no cover
    expect = None

# --------------------------------------------------------------------------------------------------------
# Network
# --------------------------------------------------------------------------------------------------------

# Remote map tiles (raster z/x/y images, vector .pbf/.mvt, OSM tile servers). Style JSON, TileJSON, sprites,
# CDN scripts and fonts are NOT matched so a vector-tile engine still gets its style; glyph PBFs under /fonts/
# are allowed too (MapLibre needs them to draw the cluster counts).
_NOT_LOCAL = r'https?://(?!127\.0\.0\.1|localhost)'
TILE_URL_RE = re.compile(
    rf'^{_NOT_LOCAL}[^/]*tile\.openstreetmap\.org/.*$'
    rf'|^{_NOT_LOCAL}[^/]+/.*\d+/\d+/\d+(?:@2x)?\.(?:png|jpe?g|webp|pbf|mvt)(?:\?.*)?$'
    rf'|^{_NOT_LOCAL}[^/]+/(?!fonts/).*\.(?:pbf|mvt|pmtiles)(?:\?.*)?$'
    rf'|^{_NOT_LOCAL}[^/]+/.*/tile/\d+/\d+/\d+(?:\?.*)?$'
)

# Remote static resources (map style, TileJSON, sprites, glyphs, CDN scripts/styles) that the e2e context
# fetches once per session and then serves from memory (see conftest.context): faster and polite.
CACHED_URL_RE = re.compile(r'^https://(?:tiles\.openfreemap\.org|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)/')


# External services the app can call (geocoding, street photos + their viewer bundle, satellite imagery, the
# invader database): never reached from the tests.
EXTERNAL_URL_RE = re.compile(
    r'^https://(?:photon\.komoot\.io|api\.panoramax\.xyz|explore\.panoramax\.fr|invader-spotter\.art'
    r'|[^/]*arcgisonline\.com|valhalla1\.openstreetmap\.de)/'
    r'|^https://cdn\.jsdelivr\.net/npm/@panoramax/'
)


def grant_geolocation(context, lat, lng, accuracy=50):
    context.grant_permissions(['geolocation'])
    context.set_geolocation({'latitude': lat, 'longitude': lng, 'accuracy': accuracy})


class _Poll:
    def __init__(self, fn, timeout):
        self.fn, self.timeout = fn, timeout

    def to_be(self, expected):
        deadline = time.monotonic() + self.timeout / 1000
        value = None
        while True:
            try:
                value = self.fn()
                if value == expected:
                    return
            except Exception as exc:  # e.g. an element/marker not there yet
                value = f'<{type(exc).__name__}: {str(exc)[:80]}>'
            if time.monotonic() > deadline:
                raise AssertionError(f'polled value never became {expected!r}; last value: {value!r}')
            time.sleep(0.1)


def expect_poll(fn, timeout=10_000):
    """Poll ``fn()`` until it equals the expected value: ``expect_poll(lambda: ...).to_be(x)``."""
    return _Poll(fn, timeout)


def api_map(page, base_url=None):
    """Raw /api/map data of the logged-in user (what is persisted server side)."""
    r = page.request.get(f'{_origin(page)}/api/map')
    return r.json()['invaders']


def api_invader(page, full_id):
    for inv in api_map(page):
        if inv['full_id'] == full_id:
            return inv
    return None


def _origin(page):
    m = re.match(r'(https?://[^/]+)', page.url)
    return m.group(1)


# --------------------------------------------------------------------------------------------------------
# Login & navigation
# --------------------------------------------------------------------------------------------------------

def login(page, base_url, name, password):
    """Log in through the real form; lands on the home page (``?next=/``)."""
    page.goto(f'{base_url}/login?next=/')
    page.get_by_label("Nom d'utilisateur").fill(name)
    page.get_by_label('Mot de passe').fill(password)
    page.locator('input[type=submit], button[type=submit]').click()
    page.wait_for_url(f'{base_url}/')


def open_map(page, base_url, query=''):
    """Open /map (optionally with a ``?lat=&lng=`` query) and wait for ``vaderMapTest.ready``."""
    page.goto(f'{base_url}/map{query}')
    page.wait_for_function('window.vaderMapTest !== undefined')
    page.evaluate('window.vaderMapTest.ready')


# --------------------------------------------------------------------------------------------------------
# Map test hook (window.vaderMapTest, see conftest.py for the contract)
# --------------------------------------------------------------------------------------------------------

def set_view(page, lat, lng, zoom):
    page.evaluate('([a, b, z]) => window.vaderMapTest.setView(a, b, z)', [lat, lng, zoom])


def get_view(page):
    return page.evaluate('window.vaderMapTest.getView()')


def map_invaders(page):
    return page.evaluate('window.vaderMapTest.invaders()')


def map_clusters(page):
    return page.evaluate('window.vaderMapTest.clusters()')


def user_position(page):
    return page.evaluate('window.vaderMapTest.userPosition()')


def open_popup(page, lat, lng):
    page.evaluate('([a, b]) => window.vaderMapTest.openPopup(a, b)', [lat, lng])


def trigger_add(page, lat, lng):
    page.evaluate('([a, b]) => window.vaderMapTest.triggerAdd(a, b)', [lat, lng])


def invader_at(page, lat, lng):
    return next((i for i in map_invaders(page) if i['lat'] == lat and i['lng'] == lng), None)


def invader_named(page, full_id):
    return next((i for i in map_invaders(page) if i['full_id'] == full_id), None)


# --------------------------------------------------------------------------------------------------------
# Map popup
# --------------------------------------------------------------------------------------------------------

def popups(page):
    """Every invader popup in the DOM (at most one is expected)."""
    return page.locator('.maplibregl-popup')


def popup(page):
    # `.last`: the Leaflet version could leave orphaned popups in the DOM after a rename/delete
    return popups(page).last


def popup_name_button(page):
    """The invader name (CITY_ID or 'Non nommé') + '(#N)' button of the popup."""
    return popup(page).locator('.name-change-btn')


def popup_name(page):
    return popup(page).locator('.name-change').inner_text().strip()


def popup_number(page):
    m = re.search(r'#(\d+)', popup_name_button(page).inner_text())
    return int(m.group(1))


def popup_image(page):
    return popup(page).locator('img.invader-img')


def popup_info_button(page):
    return popup(page).get_by_role('button', name='Informations')


def popup_favorite_button(page, on: bool | None = None):
    """The discreet heart toggle of the popup head ("Ajouter aux favoris" / "Retirer des favoris")."""
    if on is None:
        return popup(page).locator('.vm-popup-fav')
    return popup(page).get_by_role('button', name='Retirer des favoris' if on else 'Ajouter aux favoris', exact=True)


def popup_mark_button(page, marked: bool | None = None):
    """The discreet "Marquer" / "Ne plus marquer" toggle of the popup head."""
    if marked is None:
        return popup(page).locator('.vm-popup-mark')
    return popup(page).get_by_role('button', name='Ne plus marquer' if marked else 'Marquer', exact=True)


def favorite_ids(page):
    """Favourite invader ids of the logged-in user, as persisted server side."""
    return page.request.get(f'{_origin(page)}/api/map').json()['favorites']


# The popup can sit under the floating top banner and its open animation keeps it "unstable":
# dispatch the click event instead of a pointer click.
def click_popup_name(page):
    popup_name_button(page).dispatch_event('click')


def click_popup_info(page):
    popup_info_button(page).dispatch_event('click')


# --------------------------------------------------------------------------------------------------------
# Dialogs (native <dialog class=vm-dialog> stack; the topmost one carries [data-top])
# --------------------------------------------------------------------------------------------------------

def modal(page):
    """The topmost dialog (a parent stays open but covered underneath a nested one)."""
    return page.locator('dialog.vm-dialog[data-top]')


def modal_title(page):
    return modal(page).locator('.vm-dialog__title')


def modal_body(page):
    return modal(page).locator('.vm-dialog__body')


def modal_validate(page):
    return modal(page).get_by_role('button', name='Valider', exact=True)


def modal_cancel(page):
    """Annuler (top level) / Retour (nested) / Fermer (information dialog)."""
    return modal(page).get_by_role('button', name=re.compile(r'^(Annuler|Retour|Fermer)$'))


def expect_no_modal(page):
    expect(dialogs(page)).to_have_count(0)


def modal_select(page):
    return modal(page).locator('select')


def dialogs(page):
    """Every open dialog (the whole stack, covered ones included)."""
    return page.locator('dialog.vm-dialog[open]:not([data-closing])')


def settle(page):
    """Wait two animation frames: everything a just-dispatched input event triggered synchronously has run."""
    page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')


def modal_state_option(page, label):
    """The state card of the change-status dialog (role=radio) with that label."""
    return modal(page).get_by_role('radio', name=label, exact=True)


def modal_field_error(page):
    """The inline validation message of the visible dialog."""
    return modal(page).locator('.vm-field-error')


def toast(page):
    return page.locator('.vm-toast')


def modal_input(page):
    return modal(page).locator('input[type=number]')


# --------------------------------------------------------------------------------------------------------
# Fiche d'identité (information dialog) + nested dialogs
# --------------------------------------------------------------------------------------------------------

def open_fiche(page):
    click_popup_info(page)
    expect(modal_title(page)).to_contain_text("Fiche d'identité")


def fiche_claim_button(page, marked: bool | None = None):
    name = 'Ne plus marquer' if marked else 'Marquer'
    if marked is None:
        return modal(page).locator('#claim-invader')
    return modal(page).get_by_role('button', name=name, exact=True)


def fiche_favorite_button(page):
    return modal(page).locator('#mark-invader-as-favorite')


def fiche_delete_button(page):
    return modal(page).get_by_role('button', name='Supprimer', exact=True)


def fiche_users(page):
    # entries linking to a profile (the list shows an "Aucun utilisateur" placeholder when empty)
    return modal(page).locator('#invader-owners li:has(a)')


def fiche_image(page):
    return modal(page).locator('#invader-image-modal')


def fiche_status(page):
    return modal(page).locator('#invader-status')


def fiche_status_icon(page):
    return modal(page).locator('#invader-status-img')


def fiche_comment(page):
    return modal(page).locator('#invader-comment')


def fiche_coordinates(page):
    return modal(page).locator('[name=invader-coordinates]')


def fiche_date_items(page):
    return modal(page).locator('#invader-info li')


def fiche_copy_button(page):
    return modal(page).locator('#copy-coordinates')


def fiche_change_status(page, label):
    modal(page).get_by_role('button', name="Changer l'état").click()
    expect(modal_title(page)).to_contain_text('Modifier le statut')
    modal_state_option(page, label).click()
    modal_validate(page).click()
    expect(modal_title(page)).to_contain_text("Fiche d'identité")


def fiche_set_comment(page, text):
    modal(page).get_by_role('button', name=re.compile('Ajouter un commentaire|modifier')).click()
    expect(modal_title(page)).to_contain_text('commentaire')
    modal(page).locator('textarea').fill(text)
    modal_validate(page).click()
    expect(modal_title(page)).to_contain_text("Fiche d'identité")


def fiche_delete(page, confirm=True):
    fiche_delete_button(page).click()
    expect(modal_title(page)).to_have_text('Suppression')
    if confirm:
        modal_validate(page).click()
    else:
        modal_cancel(page).click()


def fiche_close(page):
    modal(page).get_by_role('button', name='Fermer', exact=True).click()


# --------------------------------------------------------------------------------------------------------
# Rename dialog (click the name in the popup) and add dialog
# --------------------------------------------------------------------------------------------------------

def rename(page, city, inv_id):
    """From an open popup: click the name, fill the dialog, validate. Returns when the dialog is submitted."""
    click_popup_name(page)
    expect(modal_title(page)).to_contain_text("Modifier l'invader")
    modal_select(page).select_option(city)
    modal_input(page).fill(str(inv_id))
    modal_validate(page).click()


def fill_city_id(page, city, inv_id):
    """Fill the city select + id input of the currently visible dialog and validate."""
    modal_select(page).select_option(city)
    modal_input(page).fill(str(inv_id))
    modal_validate(page).click()


# --------------------------------------------------------------------------------------------------------
# Filters (toggle chips of the map's bottom bar, aria-pressed)
# --------------------------------------------------------------------------------------------------------

def _filter_bar(page):
    return page.locator('#map-filters')


def _filter_chip(page, label):
    return _filter_bar(page).get_by_role('button', name=label, exact=True)


def _filter_chips(page):
    return _filter_bar(page).locator('[aria-pressed]')


def filter_selected_labels(page):
    return [c.inner_text().strip() for c in _filter_chips(page).all() if c.get_attribute('aria-pressed') == 'true']


def set_filters(page, *labels):
    """Make exactly ``labels`` (e.g. 'Marqués', 'Abîmés', 'Favoris') the active filters; none => clear all."""
    for selected in filter_selected_labels(page):
        if selected not in labels:
            _filter_chip(page, selected).click()
    for label in labels:
        if label not in filter_selected_labels(page):
            _filter_chip(page, label).click()
    for label in labels:
        expect(_filter_chip(page, label)).to_have_attribute('aria-pressed', 'true')
    assert sorted(filter_selected_labels(page)) == sorted(labels)


def filter_labels_available(page):
    return [t.strip() for t in _filter_chips(page).all_inner_texts()]


# --------------------------------------------------------------------------------------------------------
# Top bar (logo, search, user, count) and "Centrer"
# --------------------------------------------------------------------------------------------------------

def banner(page):
    return page.locator('#map-topbar')


def banner_home_link(page):
    return banner(page).get_by_role('link', name='VaderMap')


def banner_profile_link(page, username):
    return banner(page).get_by_role('link', name=username, exact=True)


def banner_count(page):
    return page.locator('#invaders-count')


def center_button(page):
    return page.get_by_role('button', name='Centrer')


def center_button_container(page):
    return page.locator('#center-to-pos-container')


def location_popover(page):
    """The "Localisation impossible." tip of the disabled "Centrer" (hover, focus or tap on its container)."""
    return page.locator('#center-to-pos-tip')


def search_box(page):
    return banner(page).get_by_role('combobox', name='Rechercher un invader ou un lieu')


def search_options(page):
    return banner(page).get_by_role('option')


def search(page, text):
    """Type ``text`` in the top bar search field (replacing what was there)."""
    box = search_box(page)
    box.fill('')
    box.press_sequentially(text)


def attribution(page):
    return page.locator('.maplibregl-ctrl-attrib')


def displayed_marker_count(page):
    """Number of invader icons drawn (unclustered) in the viewport. Icons are WebGL symbols, not DOM elements."""
    return page.evaluate('window.vaderMap.renderedInvaderIds().length')


def map_center_point(page):
    """Viewport coordinates of the centre of the map (where ``set_view`` puts its lat/lng)."""
    box = page.locator('#map').bounding_box()
    return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2


# Real pointer gestures on the map (the hook's triggerAdd bypasses them). Positions are viewport pixels.

def click_map(page, x, y):
    page.mouse.click(x, y)


def right_click_map(page, x, y):
    """Desktop "add an invader" gesture."""
    page.mouse.click(x, y, button='right')


def touch_press_map(page, x, y, duration_ms, move_by=0):
    """One-finger touch held ``duration_ms`` (optionally drifting ``move_by`` px), dispatched as real touch
    events through the Chrome DevTools Protocol. Mobile "add an invader" gesture when held >= 500 ms."""
    cdp = page.context.new_cdp_session(page)
    try:
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        if move_by:
            for step in range(1, 5):
                page.wait_for_timeout(30)
                cdp.send('Input.dispatchTouchEvent',
                         {'type': 'touchMove', 'touchPoints': [{'x': x + move_by * step / 4, 'y': y}]})
        page.wait_for_timeout(duration_ms)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    finally:
        cdp.detach()


# --------------------------------------------------------------------------------------------------------
# Map control column (compass, 2D/3D, layers, follow)
# --------------------------------------------------------------------------------------------------------

def control(page, name):
    """A button of the control column: compass, 3d, layers, follow, zoom-in, zoom-out."""
    return page.locator(f'#map-controls [data-control="{name}"]')


def layer_option(page, style):
    """An entry ('plan' | 'sombre' | 'satellite') of the layers menu."""
    return page.locator(f'#map-layers-menu [data-style="{style}"]')


def map_bearing_pitch(page):
    view = get_view(page)
    return view['bearing'], view['pitch']


def base_style(page):
    return page.evaluate('window.vaderMap.getBaseStyle()')


def drag_map(page, dx=120, dy=0):
    """A real mouse drag from the centre of the map."""
    x, y = map_center_point(page)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx / 2, y + dy / 2, steps=4)
    page.mouse.move(x + dx, y + dy, steps=4)
    page.mouse.up()


# --------------------------------------------------------------------------------------------------------
# Home / profile / stats
# --------------------------------------------------------------------------------------------------------

def home_user_links(page):
    """The collaborators list of the home page (accessible text: initial + name + privilege star)."""
    return page.locator('.hm-users a.hm-user')


def expect_cell_marked(page, label, marked=True):
    pattern = re.compile(r'(^|\s)is-marked(\s|$)')
    button = profile_cell_button(page, label)
    if marked:
        expect(button).to_have_class(pattern)
    else:
        expect(button).not_to_have_class(pattern)


def profile_cells(page):
    return page.locator('.invaders .invader')


def profile_visible_cells(page):
    return page.locator('.invaders .invader:visible')


def profile_cell(page, label):
    return page.locator('.invaders .invader').filter(has=page.get_by_text(label, exact=True))


def profile_cell_button(page, label):
    return profile_cell(page, label).locator('button.dropdown-toggle')


def profile_cell_icon(page, label):
    return profile_cell(page, label).locator('img').first


def profile_open_menu(page, label):
    profile_cell_button(page, label).click()
    return profile_cell(page, label).locator('.dropdown-menu')


def profile_search(page, text):
    box = page.locator('#invader-search')
    box.fill('')
    box.press_sequentially(text)


def profile_count_text(page):
    return page.get_by_text(re.compile(r'^\d+/\d+ invaders$'))


def profile_by_city_rows(page):
    page.get_by_text('Invaders par ville').click()
    return page.locator('details table tbody tr')


def stats_graph(page):
    return page.locator('#graph.js-plotly-plot')


def stats_logs(page):
    return page.locator('#logs-container li')


def stats_next(page):
    return page.locator('#pagination-nextBtn')


def stats_previous(page):
    return page.locator('#pagination-previousBtn')


def patchnote_modal(page):
    return page.locator('dialog.vm-dialog[open]:not([data-closing])').filter(has_text='PatchNote')


def theme_switch(page):
    return page.get_by_role('switch')


def html_theme(page):
    return page.locator('html').get_attribute('data-bs-theme')


# --------------------------------------------------------------------------------------------------------
# Walking route (#route-tray) and street photos (#streetview)
# --------------------------------------------------------------------------------------------------------

def popup_route_button(page):
    """The "Ajouter à l'itinéraire" / "Retirer de l'itinéraire" button of the popup."""
    return popup(page).locator('button.vm-popup-route')


def route_tray(page):
    return page.locator('#route-tray')


def route_stops(page):
    """The tray rows, in order (the "Ma position" row is not an invader and is excluded)."""
    return page.locator('#route-list li.vm-tray-stop[data-invader-id]')


def route_line_data(page):
    """The GeoJSON currently held by the map's `route` source (what the route-line layer draws)."""
    return page.evaluate("window.vaderMap.map.getSource('route').serialize().data")


def route_stop_names(page):
    return route_stops(page).locator('.vm-tray-stop-name')


def route_stop_subs(page):
    return route_stops(page).locator('.vm-tray-stop-sub')


def route_name(page):
    """The name of the active route in the tray head."""
    return page.locator('#route-name')


def route_compute_button(page):
    return page.locator('#route-compute')


def route_optimize_button(page):
    return page.locator('#route-optimize')


def route_mode(page, label):
    """A choice of the walk / bike control ("À pied" / "À vélo")."""
    return route_tray(page).get_by_role('radio', name=label, exact=True)


def route_distance(page):
    return page.locator('#route-distance')


def route_members(page):
    """Initials of the other members of a shared route."""
    return page.locator('#route-members .vm-tray-member')


def active_route_token(page):
    """Token of the route open in the tray (or None)."""
    return page.evaluate('window.vaderMapRoute.store.token')


def open_route(page, token):
    """Open (join) a named route in the tray, like its share link would (without reloading the page)."""
    page.evaluate('t => window.vaderMapRoute.openRoute(t)', token)


def route_menu_button(page):
    """The "Mes itinéraires" button of the tray head."""
    return page.locator('#route-menu-btn')


def route_menu(page):
    return page.locator('#route-menu')


def route_menu_names(page):
    """Names of the routes listed in "Mes itinéraires", in order."""
    return page.locator('#route-menu-list .vm-tray-route-name')


def route_menu_delete(page, name):
    """The "Supprimer" button of a route of "Mes itinéraires"."""
    return page.locator('#route-menu-list').get_by_role('button', name=f'Supprimer : {name}', exact=True)


def set_route_poll(page, ms):
    """Shorten the polling period of the active route (5 s in the app) to keep the tests fast."""
    page.evaluate('ms => window.vaderMapRoute.store.setPollInterval(ms)', ms)


def api_create_route(page, invader_ids, name=None):
    """POST /api/routes as the logged-in user; returns the route JSON."""
    body = {'invader_ids': invader_ids, **({'name': name} if name else {})}
    r = page.request.post(f'{_origin(page)}/api/routes', data=body)
    assert r.ok, r.text()
    return r.json()


def api_route(page, token):
    """GET /api/routes/<token> as the logged-in user (joins it)."""
    return page.request.get(f'{_origin(page)}/api/routes/{token}').json()


def api_remove_route_stop(page, token, invader_id):
    r = page.request.delete(f'{_origin(page)}/api/routes/{token}/stops/{invader_id}')
    assert r.ok, r.text()


def invader_db_ids(page):
    """{'PA_10': <database id>, ...} of the logged-in user's map data."""
    return {f"{i['city']}_{i['inv_id']}": i['id'] for i in api_map(page)}


def streetview_panel(page):
    return page.locator('#streetview')


def layers_menu_photos(page):
    """The "Photos de rue" switch of the layers menu."""
    return page.locator('#map-layers-menu .map-ctrl-menu-photos')


# --------------------------------------------------------------------------------------------------------
# Live navigation (#nav-banner, #nav-card, #nav-resume)
# --------------------------------------------------------------------------------------------------------

def route_start_button(page):
    """"Démarrer" in the route tray."""
    return page.locator('#route-start')


def nav_banner(page):
    return page.locator('#nav-banner')


def nav_next_name(page):
    """Name of the next invader in the navigation banner."""
    return page.locator('#nav-next-name')


def nav_stop_button(page):
    return nav_banner(page).get_by_role('button', name='Arrêter')


def nav_recenter_button(page):
    return nav_banner(page).get_by_role('button', name='Recentrer')


def nav_card(page):
    """The "invader nearby" card (arrival)."""
    return page.locator('#nav-card')


def nav_card_name(page):
    return page.locator('#nav-card-name')


def nav_mark_button(page):
    return nav_card(page).get_by_role('button', name='Marquer')


def nav_pass_button(page):
    return nav_card(page).get_by_role('button', name='Passer')


def nav_resume_button(page):
    return page.get_by_role('button', name='Reprendre le suivi', exact=True)


def move_to(context, lat, lng, accuracy=10):
    """Fake a new geolocation fix (the permission must have been granted)."""
    context.set_geolocation({'latitude': lat, 'longitude': lng, 'accuracy': accuracy})


def reload_map(page):
    """Reload /map and wait for ``vaderMapTest.ready``."""
    page.reload()
    page.wait_for_function('window.vaderMapTest !== undefined')
    page.evaluate('window.vaderMapTest.ready')
