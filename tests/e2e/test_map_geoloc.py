import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e

HERE = (48.8700, 2.3600)  # a few hundred metres from the seeded Paris invaders
FAR = (46.8, 2.7)


def near(view, lat, lng, tol=0.02):
    return abs(view['lat'] - lat) < tol and abs(view['lng'] - lng) < tol


def test_geolocation_granted_shows_the_position_and_fits_on_it(context, map_page):
    ui.grant_geolocation(context, *HERE, accuracy=300)
    page = map_page('alice')
    ui.expect_poll(lambda: ui.user_position(page) is not None).to_be(True)
    pos = ui.user_position(page)
    assert pos['lat'] == pytest.approx(HERE[0], abs=1e-6)
    assert pos['lng'] == pytest.approx(HERE[1], abs=1e-6)
    assert pos['accuracy'] == pytest.approx(300, abs=1)
    # first fix: the map fits the accuracy circle (zoomed way in from the default world view)
    ui.expect_poll(lambda: ui.get_view(page)['zoom'] >= 13).to_be(True)
    assert near(ui.get_view(page), *HERE)


def test_center_button_enabled_and_recentres(context, map_page):
    ui.grant_geolocation(context, *HERE, accuracy=300)
    page = map_page('alice')
    expect(ui.center_button(page)).to_be_enabled()
    ui.expect_poll(lambda: near(ui.get_view(page), *HERE)).to_be(True)
    ui.set_view(page, *FAR, 5)
    assert not near(ui.get_view(page), *HERE)
    ui.center_button(page).click()
    ui.expect_poll(lambda: near(ui.get_view(page), *HERE)).to_be(True)
    assert ui.get_view(page)['zoom'] >= 13


def test_geolocation_updates_move_the_marker(context, map_page):
    ui.grant_geolocation(context, *HERE, accuracy=300)
    page = map_page('alice')
    ui.expect_poll(lambda: ui.user_position(page) is not None).to_be(True)
    context.set_geolocation({'latitude': 48.8800, 'longitude': 2.3700, 'accuracy': 100})
    ui.expect_poll(lambda: round(ui.user_position(page)['lat'], 4)).to_be(48.88)
    assert ui.user_position(page)['accuracy'] == pytest.approx(100, abs=1)


def test_geolocation_denied_disables_the_center_button(map_page):
    page = map_page('alice')
    expect(ui.center_button(page)).to_be_disabled()
    assert ui.user_position(page) is None
    # the map stays on its default world view
    assert ui.get_view(page)['zoom'] == 3


def test_geolocation_denied_explains_why(map_page):
    page = map_page('alice')
    expect(ui.center_button(page)).to_be_disabled()
    ui.center_button_container(page).dispatch_event('click')
    expect(ui.location_popover(page)).to_contain_text('Localisation impossible.')


def test_deep_link_opens_popup_zooms_and_cleans_the_url(map_page):
    lat, lng = d.pos('PA_12')
    page = map_page('alice', f'?lat={lat}&lng={lng}')
    expect(ui.popup(page)).to_be_visible()
    assert ui.popup_name(page) == 'PA_12'
    view = ui.get_view(page)
    assert view['zoom'] >= 18
    assert near(view, lat, lng, 0.005)
    assert '?' not in page.url and page.url.endswith('/map')


def test_deep_link_is_not_overridden_by_geolocation(context, map_page):
    ui.grant_geolocation(context, 43.2965, 5.3698, accuracy=100)  # Marseille
    lat, lng = d.pos('PA_14')
    page = map_page('alice', f'?lat={lat}&lng={lng}')
    ui.expect_poll(lambda: ui.user_position(page) is not None).to_be(True)  # geolocation did arrive
    view = ui.get_view(page)
    assert near(view, lat, lng, 0.005) and view['zoom'] >= 18
    expect(ui.popup(page)).to_be_visible()
    assert ui.popup_name(page) == 'PA_14'


def test_deep_link_unknown_position_just_opens_the_map(map_page):
    page = map_page('alice', '?lat=10.5&lng=20.5')
    assert len(ui.map_invaders(page)) == d.TOTAL
    expect(ui.popup(page)).to_have_count(0)
