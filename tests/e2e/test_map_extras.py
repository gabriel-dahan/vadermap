"""Smoke tests of the extras: routes (optimise) and Panoramax street photos (every remote call is faked)."""
import json

import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e

CORS = {'access-control-allow-origin': '*'}


def test_route_optimise_shares_the_new_order_and_draws_the_line(alice_map):
    page = alice_map
    requests = []

    def fake_route(route):
        requests.append(route.request.post_data_json)
        route.fulfill(status=200, content_type='application/json', body=json.dumps({
            'geometry': {'type': 'LineString', 'coordinates': [[2.3522, 48.8566], [2.3526, 48.8568], [2.3524, 48.8567]]},
            'distance_km': 2.4, 'duration_s': 1740, 'order': [0, 2, 1],
            'legs': [{'distance_km': 0.4, 'duration_s': 300}, {'distance_km': 0.2, 'duration_s': 120}],
        }))

    page.route('**/api/route', fake_route)
    for name in ('PA_10', 'PA_11', 'PA_12'):
        ui.open_popup(page, *d.pos(name))
        expect(ui.popup_route_button(page)).to_contain_text("Ajouter à l'itinéraire")
        ui.popup_route_button(page).dispatch_event('click')
        expect(ui.popup_route_button(page)).to_contain_text("Retirer de l'itinéraire")
    expect(ui.route_tray(page)).to_be_visible()
    expect(ui.route_stop_names(page)).to_have_text(['PA_10', 'PA_11', 'PA_12'])

    ui.route_optimize_button(page).click()
    expect(ui.route_distance(page)).to_have_text('2,4 km')
    expect(page.locator('#route-duration')).to_have_text('29 min')
    # the optimised order is displayed and shared (saved on the server) ...
    expect(ui.route_stop_names(page)).to_have_text(['PA_10', 'PA_12', 'PA_11'])
    ids = ui.invader_db_ids(page)
    token = ui.active_route_token(page)
    ui.expect_poll(lambda: [s['invader_id'] for s in ui.api_route(page, token)['stops']]).to_be(
        [ids['PA_10'], ids['PA_12'], ids['PA_11']])
    assert requests == [{'points': [list(d.pos(n)) for n in ('PA_10', 'PA_11', 'PA_12')], 'optimize': True,
                         'mode': 'pedestrian'}]
    ui.expect_poll(lambda: len(ui.route_line_data(page).get('geometry', {}).get('coordinates', []))).to_be(3)
    # ... and the line already follows it: no second request
    page.wait_for_timeout(900)
    assert len(requests) == 1


def test_street_photos_open_the_nearest_picture_or_say_there_is_none(alice_map):
    page = alice_map
    lng, lat = d.PARIS[1], d.PARIS[0]
    pictures = [{
        'id': 'pic-1', 'geometry': {'type': 'Point', 'coordinates': [lng, lat]},
        'properties': {'datetime': '2024-05-12T10:00:00Z', 'license': 'CC-BY-SA-4.0', 'geovisio:producer': 'Camille',
                       'view:azimuth': 90},
        'assets': {'sd': {'href': '/img/invader-logo.png'}},
    }]

    def fake_search(route):
        route.fulfill(status=200, content_type='application/geo+json', headers=CORS,
                      body=json.dumps({'type': 'FeatureCollection', 'features': pictures}))

    page.route('https://api.panoramax.xyz/api/search**', fake_search)
    ui.set_view(page, *d.PARIS, 17)
    ui.control(page, 'layers').click()
    ui.layers_menu_photos(page).click()
    expect(ui.layers_menu_photos(page)).to_have_attribute('aria-checked', 'true')
    ui.expect_poll(lambda: page.evaluate("window.vaderMap.map.getLayoutProperty('pano-sequences', 'visibility')")).to_be('visible')

    page.evaluate('([a, b]) => window.vaderMapStreetView.openNear({lat: a, lng: b})', [lat, lng])
    expect(ui.streetview_panel(page)).to_be_visible()
    expect(page.locator('#streetview-meta')).to_contain_text('12 mai 2024')
    expect(page.locator('#streetview-meta')).to_contain_text('CC-BY-SA-4.0')
    expect(ui.streetview_panel(page).locator('img.vm-sv-fallback')).to_be_visible()
    ui.streetview_panel(page).get_by_role('button', name='Fermer la photo').click()
    expect(ui.streetview_panel(page)).to_be_hidden()

    pictures.clear()
    page.evaluate('([a, b]) => window.vaderMapStreetView.openNear({lat: a, lng: b})', [lat, lng])
    expect(ui.toast(page).filter(has_text='Aucune photo à proximité.')).to_be_visible()
    expect(ui.streetview_panel(page)).to_be_hidden()
