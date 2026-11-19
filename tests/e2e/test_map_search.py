import json
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e

NOTRE_DAME = (48.8530, 2.3499)
PHOTON = {'features': [
    {'geometry': {'type': 'Point', 'coordinates': [NOTRE_DAME[1], NOTRE_DAME[0]]},
     'properties': {'name': 'Cathédrale Notre-Dame', 'city': 'Paris', 'country': 'France', 'type': 'house'}},
    {'geometry': {'type': 'Point', 'coordinates': [4.83, 45.76]},
     'properties': {'name': 'Notre-Dame de Fourvière', 'city': 'Lyon', 'country': 'France', 'type': 'house'}},
]}


def near(view, lat, lng, tol=0.002):
    return abs(view['lat'] - lat) < tol and abs(view['lng'] - lng) < tol


def test_search_an_invader_id_flies_to_it_and_clears_hiding_filters(alice_map):
    page = alice_map
    ui.set_filters(page, 'Marqués')  # PA_13 is not claimed by alice: hidden
    ui.search(page, 'pa1')
    options = ui.search_options(page)
    expect(options).to_have_count(7)  # PA_10 ... PA_16, in numeric order
    for _ in range(4):
        page.keyboard.press('ArrowDown')
    expect(options.nth(3)).to_have_attribute('aria-selected', 'true')
    expect(options.nth(3)).to_contain_text('PA_13')
    page.keyboard.press('Enter')
    ui.expect_poll(lambda: ui.popup_name(page)).to_be('PA_13')
    assert ui.filter_selected_labels(page) == []
    assert near(ui.get_view(page), *d.pos('PA_13'), tol=0.005)

    # "PA 13" / "PA_13" spellings, and an id that is not on the map
    ui.search(page, 'PA_13')
    expect(options).to_have_count(1)
    ui.search(page, 'pa 999')
    expect(options).to_have_count(0)
    expect(page.locator('#map-search-panel')).to_contain_text('Aucun invader')


def test_search_a_place_queries_photon_with_the_query_and_map_centre_only(alice_map):
    page = alice_map
    requests = []

    def photon(route):
        requests.append(route.request.url)
        route.fulfill(status=200, content_type='application/json', body=json.dumps(PHOTON))

    page.route('https://photon.komoot.io/**', photon)
    ui.set_view(page, *d.PARIS, 12)
    ui.search(page, 'notre dame')
    options = ui.search_options(page)
    expect(options).to_have_count(2)
    expect(options.first).to_contain_text('Cathédrale Notre-Dame')

    assert len(requests) == 1  # debounced: one request for the whole word
    query = parse_qs(urlparse(requests[0]).query)
    assert set(query) == {'q', 'limit', 'lang', 'lat', 'lon'}
    assert query['q'] == ['notre dame']
    assert abs(float(query['lat'][0]) - d.PARIS[0]) < 0.01 and abs(float(query['lon'][0]) - d.PARIS[1]) < 0.01

    options.first.click()
    ui.expect_poll(lambda: near(ui.get_view(page), *NOTRE_DAME)).to_be(True)
    expect(options).to_have_count(0)
