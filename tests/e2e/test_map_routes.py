"""Named, shared routes: creation from the popup, walk / bike, share link, live edits, personal progress.
/api/route (Valhalla) is always faked; the named-route API is the real one."""
import json
import re

import pytest
from playwright.sync_api import expect

from . import _data as d, ui
from .conftest import _serve_cached

pytestmark = pytest.mark.e2e


def fake_valhalla(page):
    """Fake /api/route answering every request in the given order; returns the list of request bodies."""
    requests = []

    def handler(route):
        body = route.request.post_data_json
        requests.append(body)
        n = len(body['points'])
        route.fulfill(status=200, content_type='application/json', body=json.dumps({
            'geometry': {'type': 'LineString', 'coordinates': [[lng, lat] for lat, lng in body['points']]},
            'distance_km': 1.2 * (n - 1), 'duration_s': 600 * (n - 1), 'order': list(range(n)),
            'legs': [{'distance_km': 1.2, 'duration_s': 600}] * (n - 1),
        }))

    page.route('**/api/route', handler)
    return requests


def poll_requests(page, fn):
    """Like ui.expect_poll, but lets Playwright dispatch the fake /api/route handler while waiting."""
    def value():
        page.wait_for_timeout(50)
        return fn()
    return ui.expect_poll(value)


@pytest.fixture()
def bob_page(browser, browser_context_args, auth_states):
    """A second browser (bob, logged in), hermetic like the main one."""
    ctx = browser.new_context(**browser_context_args)
    ctx.route(ui.CACHED_URL_RE, _serve_cached)
    ctx.route(ui.EXTERNAL_URL_RE, lambda route: route.abort())
    ctx.route(ui.TILE_URL_RE, lambda route: route.abort())
    ctx.set_default_timeout(10_000)
    ctx.add_cookies(auth_states['bob']['cookies'])
    yield ctx.new_page()
    ctx.close()


def test_popup_creates_a_route_and_walk_bike_switches_the_mode(alice_map):
    page = alice_map
    requests = fake_valhalla(page)
    names = ('PA_11', 'PA_13', 'PA_15')
    for name in names:
        ui.open_popup(page, *d.pos(name))
        ui.popup_route_button(page).dispatch_event('click')
        expect(ui.popup_route_button(page)).to_contain_text("Retirer de l'itinéraire")
    expect(ui.route_stop_names(page)).to_have_text(list(names))
    expect(ui.route_name(page)).to_have_text(re.compile(r'^Itinéraire du \d\d/\d\d$'))
    token = ui.active_route_token(page)
    assert [s['invader_id'] for s in ui.api_route(page, token)['stops']] == [ui.invader_db_ids(page)[n] for n in names]

    ui.route_compute_button(page).click()
    expect(ui.route_distance(page)).to_have_text('2,4 km')
    points = [list(d.pos(n)) for n in names]
    assert requests == [{'points': points, 'optimize': False, 'mode': 'pedestrian'}]

    # bike: shared setting, and the line follows by itself (same points, same order)
    ui.route_mode(page, 'À vélo').click()
    expect(ui.route_mode(page, 'À vélo')).to_have_attribute('aria-checked', 'true')
    poll_requests(page, lambda: requests[-1]['mode']).to_be('bicycle')
    assert requests[-1] == {'points': points, 'optimize': False, 'mode': 'bicycle'}
    assert ui.api_route(page, token)['mode'] == 'bicycle'


def test_shared_link_shows_the_route_and_follows_the_edits(alice_map, bob_page, base_url):
    alice = alice_map
    ids = ui.invader_db_ids(alice)
    route = ui.api_create_route(alice, [ids['PA_10'], ids['PA_11'], ids['PA_13']], name='Sortie du dimanche')

    bob = bob_page
    ui.open_map(bob, base_url, f"?route={route['token']}")
    expect(ui.route_tray(bob)).to_be_visible()
    expect(ui.route_name(bob)).to_have_text('Sortie du dimanche')
    expect(ui.route_stop_names(bob)).to_have_text(['PA_10', 'PA_11', 'PA_13'])
    expect(ui.route_stop_subs(bob).first).to_contain_text('Déjà flashé')  # bob had flashed PA_10 before
    expect(ui.route_members(bob)).to_have_text(['A'])
    assert 'route=' not in bob.url
    assert len(ui.api_route(alice, route['token'])['members']) == 2

    ui.set_route_poll(bob, 300)
    ui.api_remove_route_stop(alice, route['token'], ids['PA_11'])
    expect(ui.route_stop_names(bob)).to_have_text(['PA_10', 'PA_13'])


def test_marking_a_stop_takes_it_out_of_my_view_and_recomputes_in_order(alice_map):
    page = alice_map
    requests = fake_valhalla(page)
    ids = ui.invader_db_ids(page)
    names = ('PA_11', 'PA_13', 'PA_15')
    route = ui.api_create_route(page, [ids[n] for n in names])
    ui.open_route(page, route['token'])
    expect(ui.route_stop_names(page)).to_have_text(list(names))
    ui.route_compute_button(page).click()
    expect(ui.route_distance(page)).to_have_text('2,4 km')

    ui.open_popup(page, *d.pos('PA_13'))
    ui.open_fiche(page)
    ui.fiche_claim_button(page, marked=False).click()
    expect(ui.fiche_claim_button(page, marked=True)).to_be_visible()

    expect(ui.route_stop_names(page)).to_have_text(['PA_11', 'PA_15'])
    poll_requests(page, lambda: requests[-1]['points']).to_be([list(d.pos('PA_11')), list(d.pos('PA_15'))])
    expect(ui.route_distance(page)).to_have_text('1,2 km')
    # personal: the shared route keeps its three stops
    assert len(ui.api_route(page, route['token'])['stops']) == 3


def test_phone_adds_several_invaders_in_a_row_without_opening_the_tray(page, map_page):
    page.set_viewport_size({'width': 390, 'height': 844})
    map_page('alice')
    for n, name in enumerate(('PA_11', 'PA_13'), start=1):
        ui.open_popup(page, *d.pos(name))
        ui.popup_route_button(page).dispatch_event('click')
        expect(ui.popup_route_button(page)).to_contain_text("Retirer de l'itinéraire")  # the popup stays open
        expect(ui.toast(page).last).to_contain_text(f"{n} invader")
    expect(ui.route_tray(page)).to_be_hidden()
    ids = ui.invader_db_ids(page)
    stops = ui.api_route(page, ui.active_route_token(page))['stops']
    assert [s['invader_id'] for s in stops] == [ids['PA_11'], ids['PA_13']]


def test_my_routes_hides_empty_leftovers_and_stays_listed_after_deleting_the_active_route(alice_map):
    page = alice_map
    ids = ui.invader_db_ids(page)
    ui.api_create_route(page, [], name='Vide')
    ui.api_create_route(page, [ids['PA_11']], name='Balade')
    active = ui.api_create_route(page, [ids['PA_13']], name='En cours')
    ui.open_route(page, active['token'])

    ui.route_menu_button(page).click()
    expect(ui.route_menu_names(page)).to_have_text(['En cours', 'Balade'])
    ui.route_menu_delete(page, 'En cours').click()
    ui.modal_validate(page).click()
    expect(ui.route_menu(page)).to_be_visible()
    expect(ui.route_menu_names(page)).to_have_text(['Balade'])
