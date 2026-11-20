import pytest
from playwright.sync_api import expect

from . import ui

pytestmark = pytest.mark.e2e

HERE = (48.8700, 2.3600)
THERE = (48.8800, 2.3700)


def near(view, lat, lng, tol=0.002):
    return abs(view['lat'] - lat) < tol and abs(view['lng'] - lng) < tol


def test_compass_3d_and_layers_controls(map_page):
    page = map_page('alice')

    # compass: click resets the bearing to north
    page.evaluate('window.vaderMap.map.setBearing(45)')
    ui.expect_poll(lambda: round(ui.map_bearing_pitch(page)[0])).to_be(45)
    ui.control(page, 'compass').click()
    ui.expect_poll(lambda: round(ui.map_bearing_pitch(page)[0])).to_be(0)

    # 2D / 3D toggle
    expect(ui.control(page, '3d')).to_have_text('3D')
    ui.control(page, '3d').click()
    expect(ui.control(page, '3d')).to_have_text('2D')
    ui.expect_poll(lambda: round(ui.map_bearing_pitch(page)[1])).to_be(60)
    ui.control(page, '3d').click()
    expect(ui.control(page, '3d')).to_have_text('3D')
    ui.expect_poll(lambda: round(ui.map_bearing_pitch(page)[1])).to_be(0)

    # layers menu
    ui.control(page, 'layers').click()
    ui.layer_option(page, 'satellite').click()
    ui.expect_poll(lambda: ui.base_style(page)).to_be('satellite')
    ui.control(page, 'layers').click()
    expect(ui.layer_option(page, 'satellite')).to_have_attribute('aria-checked', 'true')
    page.keyboard.press('Escape')
    expect(ui.layer_option(page, 'satellite')).to_be_hidden()


def test_follow_mode_tracks_the_position_until_the_user_drags(context, map_page):
    ui.grant_geolocation(context, *HERE, accuracy=50)
    page = map_page('alice')
    expect(ui.control(page, 'follow')).to_be_enabled()
    ui.set_view(page, 48.9, 2.5, 12)

    ui.control(page, 'follow').click()
    expect(ui.control(page, 'follow')).to_have_attribute('data-follow', 'follow')
    ui.expect_poll(lambda: near(ui.get_view(page), *HERE)).to_be(True)

    context.set_geolocation({'latitude': THERE[0], 'longitude': THERE[1], 'accuracy': 50})
    ui.expect_poll(lambda: near(ui.get_view(page), *THERE)).to_be(True)

    ui.drag_map(page)
    expect(ui.control(page, 'follow')).to_have_attribute('data-follow', 'off')
    moved = ui.get_view(page)
    context.set_geolocation({'latitude': HERE[0], 'longitude': HERE[1], 'accuracy': 50})
    ui.expect_poll(lambda: round(ui.user_position(page)['lat'], 4)).to_be(HERE[0])
    ui.settle(page)  # the position update has been handled: a still-active follow mode would have moved the view
    assert ui.get_view(page)['lat'] == pytest.approx(moved['lat'], abs=1e-4)
