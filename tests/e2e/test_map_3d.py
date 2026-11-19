import pytest

from . import _data as d, ui

pytestmark = pytest.mark.e2e

IDS = 'window.vaderMapTest.invaders().map(i => i.id).sort((a, b) => a - b)'


def test_base_style_switch_keeps_invaders_and_persists(alice_map):
    page = alice_map
    ids = page.evaluate(IDS)
    ui.set_view(page, *d.PARIS, 10)
    assert page.evaluate('window.vaderMapTest.clusters().length') > 0
    ui.open_popup(page, *d.pos('PA_10'))

    for name in ('satellite', 'sombre'):
        page.evaluate('n => window.vaderMap.setBaseStyle(n)', name)
        page.evaluate('window.vaderMap.waitIdle()')
        assert page.evaluate('window.vaderMapTest.baseStyle()') == name
        assert page.evaluate(IDS) == ids
        assert page.evaluate('window.vaderMap.map.hasImage("invader-logo.png")')
        assert page.evaluate('window.vaderMap.map.getLayer("invaders") !== undefined')
        assert page.locator('.maplibregl-popup .name-change-btn').count() == 1

    ui.set_view(page, *d.PARIS, 10)
    assert page.evaluate('window.vaderMapTest.clusters().length') > 0
    page.reload()
    page.evaluate('window.vaderMapTest.ready')
    assert page.evaluate('window.vaderMapTest.baseStyle()') == 'sombre'


def test_3d_pitches_the_map_and_keeps_invaders(alice_map):
    page = alice_map
    ids = page.evaluate(IDS)
    ui.set_view(page, *d.PARIS, 16)
    page.evaluate('window.vaderMap.set3D(true)')
    assert page.evaluate('window.vaderMapTest.is3D()')
    assert abs(ui.get_view(page)['pitch'] - 60) < 1
    ui.open_popup(page, *d.pos('PA_10'))
    assert ui.popup_name(page) == 'PA_10'
    assert page.evaluate(IDS) == ids

    page.evaluate('window.vaderMap.set3D(false)')
    assert ui.get_view(page)['pitch'] == 0
