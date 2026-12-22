"""End-to-end (Playwright) infrastructure for VaderMap.

Run with ``make e2e`` (pytest-xdist, ``E2E_WORKERS`` processes, default 4: each worker has its own database file
and its own server port) or ``make e2e-serial`` (one process, for debugging). These tests are excluded from the default
``pytest`` run (``make test`` / deploy) because they need a browser (``uv run playwright install chromium``).

Layout
------
* ``conftest.py``  server, DB seeding, browser context, ``page`` fixtures and the test-hook contract below.
* ``ui.py``        EVERY css selector / UI-specific interaction (login, popup, modals, filters, ...).
                   When the UI changes (new popup, new dialogs, filter chips...) only this file is edited.
* ``test_*.py``    behaviour assertions on user-visible French text; never touch map-engine internals.

THE MAP TEST HOOK CONTRACT  (``window.vaderMapTest``, defined only on /map)
---------------------------------------------------------------------------
Markers are not reliably clickable from tests, so map interactions go through ``window.vaderMapTest``.
It is engine-agnostic: the Leaflet page implements it today (inline script of ``map.html``) and the MapLibre
rewrite must implement the very same contract. Zoom values are ALWAYS in LEAFLET zoom units (256px tiles;
MapLibre zoom = Leaflet zoom - 1).

    ready: Promise<void>
        Resolves once data is loaded, markers are on the map and the initial view (including deep-link
        handling) is settled. (A geolocation fit may still arrive later: poll ``userPosition()``.)
    setView(lat, lng, zoom): Promise<void>
        Jump without animation; resolves after rendering settled (clusters recomputed).
    getView(): {lat, lng, zoom, bearing, pitch}
        (Leaflet: bearing 0, pitch 0.)
    invaders(): Array<{id, full_id, lat, lng, state, claimed, icon}>
        Invaders currently in the map's data set AFTER filters (not limited to the viewport).
        ``icon`` = basename of the icon PNG used for that marker (e.g. 'invader-logo-white-damaged.png');
        ``claimed`` = claimed by the current user. ``full_id`` is 'CITY_ID' ('None_None' when unnamed).
    clusters(): Array<{count, dark}>
        Clusters currently rendered in the viewport.
    openPopup(lat, lng): Promise<void>
        Open that invader's popup as a user click would; resolves once the popup DOM is visible.
    triggerAdd(lat, lng): Promise<void>
        Perform the gesture that starts "add an invader" at that position (Leaflet: fire the map 'click'
        with that latlng; the MapLibre version fires its long-press/right-click equivalent); resolves once the
        add dialog is visible.
    userPosition(): {lat, lng, accuracy} | null
        The displayed geolocation marker / accuracy circle.

Other conventions
-----------------
* ``scraper.get_image_link`` is patched to a local static image, tile requests are aborted (hermetic); the
  remaining remote static files (map style, glyphs, CDN) are cached in memory for the session.
* Dataset (see ``seed`` below): users alice (privileges 2), bob, carol (patchnote_seen False).
"""
import re
import threading
from datetime import datetime, timedelta

import pytest
import requests
from passlib.hash import sha256_crypt
from werkzeug.serving import make_server

from . import ui

try:
    from playwright.sync_api import Error as PlaywrightError
except ImportError:  # e.g. a deploy without dev dependencies: do not even collect the e2e tests
    collect_ignore_glob = ['test_*.py']
    PlaywrightError = Exception

LOCAL_IMAGE = '/img/invader-logo.png'

# --- Seed dataset (ids are assigned in this order => "#N" numbers are predictable) -------------------------
# key: (city, inv_id, lat, lng, state, claimed_by, comment, days_ago)
PARIS = (48.8566, 2.3522)
SEED_INVADERS = [
    ('PA', 10, 48.8566, 2.3522, 0, ['alice', 'bob'], None, 2),                 # #1 bon état, claimed (alice owner)
    ('PA', 11, 48.8567, 2.3524, 0, [], None, 5),                               # #2 bon état, unclaimed
    ('PA', 12, 48.8568, 2.3526, 1, ['alice'], None, 5),                        # #3 introuvable, claimed
    ('PA', 13, 48.8569, 2.3528, 2, [], None, 5),                               # #4 détruit, unclaimed
    ('PA', 14, 48.8570, 2.3530, 3, ['alice'], None, 5),                        # #5 abîmé, claimed
    ('PA', 15, 48.8571, 2.3532, 3, [], 'Au dessus de la porte', 5),            # #6 abîmé, unclaimed, comment
    (None, None, 48.8572, 2.3534, 0, [], None, 5),                             # #7 unnamed
    ('PA', 16, 48.8573, 2.3536, 2, ['alice'], None, 5),                        # #8 détruit, claimed
    ('LDN', 5, 51.5074, -0.1278, 0, ['bob'], None, 5),                         # #9 London, claimed by bob
]
SEED = {
    # name: (password, privileges, patchnote_seen)
    'alice': ('pw-alice', 2, True),
    'bob': ('pw-bob', 0, True),
    'carol': ('pw-carol', 0, False),
}


@pytest.fixture(scope='session')
def e2e_app(app):
    """The Flask app (temp DB, migrations) with offline fake cities (+ LIL for the LIL_0 special case)."""
    from src import scraper
    scraper.cities = {
        'PA': {'name': 'Paris', 'invaders': 1500},
        'LDN': {'name': 'London', 'invaders': 150},
        'LIL': {'name': 'Lille', 'invaders': 300},
    }
    mp = pytest.MonkeyPatch()
    mp.setattr(scraper, 'get_image_link', lambda city, number: LOCAL_IMAGE)
    yield app
    mp.undo()


@pytest.fixture(scope='session')
def live_server(e2e_app):
    server = make_server('127.0.0.1', 0, e2e_app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    thread.join(timeout=5)


@pytest.fixture(scope='session')
def base_url(live_server):
    return f'http://127.0.0.1:{live_server.server_port}'


_HASHES = {}  # sha256_crypt is deliberately slow: hash each password once per worker
_USER_IDS = {}  # name -> id, kept stable across tests so that saved login sessions stay valid


def _reset_dataset(app):
    """Reset invaders/actions and the seed users' state, then insert the known dataset.

    The seed users are updated in place (never recreated) so their ids, hence the session cookies saved by
    ``auth_states``, stay valid. Any other user (e.g. created by a signup test) is removed."""
    from src import db
    from src.models import Action, Invader, Route, RouteDone, RouteMember, RouteStop, User, users_favorites, users_invaders

    with app.app_context():
        # named routes reference invaders and users (no FK cascade on SQLite without the pragma): clear them first
        for model in (RouteDone, RouteStop, RouteMember, Route):
            db.session.query(model).delete()
        db.session.execute(users_invaders.delete())
        db.session.execute(users_favorites.delete())  # invader ids get reused: favourites must not leak between tests
        db.session.query(Action).delete()
        db.session.query(Invader).delete()
        db.session.query(User).filter(User.name.notin_(list(SEED))).filter(
            User.id.notin_(list(_USER_IDS.values()))).delete(synchronize_session=False)

        users = {}
        for name, (pw, privileges, seen) in SEED.items():
            if pw not in _HASHES:
                _HASHES[pw] = sha256_crypt.hash(pw)
            user = db.session.get(User, _USER_IDS[name]) if name in _USER_IDS else None
            if user is None:
                user = User(name=name)
                db.session.add(user)
            user.name, user.passwd, user.privileges, user.patchnote_seen, user.theme = (
                name, _HASHES[pw], privileges, seen, 0)
            users[name] = user
        db.session.flush()
        _USER_IDS.update({name: user.id for name, user in users.items()})

        now = datetime.now()
        invaders = []
        for city, inv_id, lat, lng, state, claimed_by, comment, days_ago in SEED_INVADERS:
            inv = Invader(city=city, inv_id=inv_id, lat=lat, lng=lng, state=state, comment=comment,
                          date=now - timedelta(days=days_ago, hours=1))
            db.session.add(inv)
            db.session.flush()
            for name in claimed_by:  # order matters: users[0] is the "owner"
                db.session.execute(users_invaders.insert().values(invader_id=inv.id, user_id=users[name].id))
            invaders.append(inv)

        # Enough logs for the stats pagination (7 per page): 9 "added" + a state change + a comment.
        for i, inv in enumerate(invaders):
            db.session.add(Action(kind=1, user_name='alice', user_id=users['alice'].id, invader_id=inv.id,
                                  new_data=inv.get_full_id() if inv.city else f'NN (#{inv.id})',
                                  date=now - timedelta(hours=20 - i)))
        db.session.add(Action(kind=3, user_name='bob', user_id=users['bob'].id, invader_id=invaders[2].id,
                              old_data='0', new_data='1', date=now - timedelta(hours=5)))
        db.session.add(Action(kind=4, user_name='alice', user_id=users['alice'].id, invader_id=invaders[5].id,
                              old_data=None, new_data='Au dessus de la porte', date=now - timedelta(hours=4)))
        db.session.commit()


@pytest.fixture()
def seed(e2e_app):
    """Reset users/invaders/actions and insert the known dataset. Returns a dict with names and passwords."""
    _reset_dataset(e2e_app)
    return {name: pw for name, (pw, _, _) in SEED.items()}


@pytest.fixture(scope='session')
def auth_states(browser, browser_context_args, base_url, e2e_app):
    """Cookies of alice and bob, obtained once per worker through the real /login form (Playwright
    ``storage_state``). The seed keeps user ids stable, so they remain valid for the whole session."""
    _reset_dataset(e2e_app)
    states = {}
    for name in ('alice', 'bob'):
        ctx = browser.new_context(**browser_context_args)
        ctx.set_default_timeout(10_000)
        page = ctx.new_page()
        ui.login(page, base_url, name, SEED[name][0])
        states[name] = ctx.storage_state()
        ctx.close()
    return states


@pytest.fixture(scope='session')
def browser_context_args(browser_context_args):
    return {**browser_context_args, 'viewport': {'width': 1280, 'height': 800}, 'locale': 'fr-FR'}


@pytest.fixture(scope='session')
def browser_type_launch_args(browser_type_launch_args):
    """WebGL (MapLibre) in headless Chromium: software rendering through SwiftShader."""
    args = [*browser_type_launch_args.get('args', []), '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
            # parallel pages must keep rendering frames (MapLibre only fires 'load' from its render loop)
            '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
            '--disable-background-timer-throttling']
    return {**browser_type_launch_args, 'args': args}


# url -> (status, headers, body) of remote static resources, shared by every test of the session.
_REMOTE_CACHE = {}
_DROPPED_HEADERS = {'content-encoding', 'content-length', 'transfer-encoding'}


def _fetch_remote(url, request_headers):
    """Fetch a remote static file with ``requests``. Playwright's own ``route.fetch`` sometimes stalls for tens
    of seconds on the first connection to a host here (IPv6 happy-eyeballs), which hung whole tests."""
    headers = {k: v for k, v in request_headers.items() if k.lower() in {'accept', 'accept-language', 'user-agent'}}
    r = requests.get(url, headers=headers, timeout=15)
    out = {k: v for k, v in r.headers.items() if k.lower() not in _DROPPED_HEADERS}
    return r.status_code, out, r.content


def _serve_cached(route):
    request = route.request
    if request.method != 'GET':
        route.fallback()
        return
    try:
        hit = _REMOTE_CACHE.get(request.url)
        if hit is None:
            hit = _fetch_remote(request.url, request.headers)
            if hit[0] == 200:
                _REMOTE_CACHE[request.url] = hit
        status, headers, body = hit
        route.fulfill(status=status, headers=headers, body=body)
    except requests.RequestException:
        route.abort()
    except PlaywrightError:  # the test ended (context closed) while the request was in flight
        pass


@pytest.fixture()
def context(context):
    """Hermetic network: map tiles are aborted; style JSON / sprites / glyphs / CDN files are fetched once per
    session and served from memory."""
    context.route(ui.CACHED_URL_RE, _serve_cached)
    # Third-party services: never reached. Tests that exercise them fake the responses with ``page.route`` (page
    # routes win over context routes). The Panoramax viewer bundle is blocked too: the app then shows the plain photo.
    context.route(ui.EXTERNAL_URL_RE, lambda route: route.abort())
    context.route(ui.TILE_URL_RE, lambda route: route.abort())  # registered last => checked first
    context.set_default_timeout(10_000)
    return context


def _sign_in(page, base_url, seed, auth_states, name):
    """Log in as ``name``: reuse the saved session when there is one, else go through the real form."""
    if name in auth_states:
        page.context.add_cookies(auth_states[name]['cookies'])
    else:
        ui.login(page, base_url, name, seed[name])


@pytest.fixture()
def login(page, base_url, seed, auth_states):
    def _login(name='alice'):
        _sign_in(page, base_url, seed, auth_states, name)
        page.goto(f'{base_url}/')
        return page
    return _login


@pytest.fixture()
def map_page(page, base_url, seed, auth_states):
    """Factory: log in as ``name`` and open /map (waiting for ``vaderMapTest.ready``)."""
    def _open(name='alice', query=''):
        _sign_in(page, base_url, seed, auth_states, name)
        ui.open_map(page, base_url, query)
        return page
    return _open


@pytest.fixture()
def alice_map(map_page):
    return map_page('alice')


@pytest.fixture()
def bob_map(map_page):
    return map_page('bob')
