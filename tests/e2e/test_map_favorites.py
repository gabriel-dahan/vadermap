import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e


def favorites(page):
    return sorted(i['full_id'] for i in ui.map_invaders(page) if i['favorite'])


def test_popup_heart_toggles_the_favorite(alice_map):
    page = alice_map
    ui.open_popup(page, *d.pos('PA_11'))
    expect(ui.popup_favorite_button(page, on=False)).to_be_visible()
    assert favorites(page) == []

    ui.popup_favorite_button(page, on=False).click()
    expect(ui.popup_favorite_button(page, on=True)).to_have_attribute('aria-pressed', 'true')
    ui.expect_poll(lambda: favorites(page)).to_be(['PA_11'])
    ui.expect_poll(lambda: len(ui.favorite_ids(page))).to_be(1)
    # the heart badge layer only shows the favourite
    assert page.evaluate('window.vaderMap.map.hasImage("vm-fav-heart")')
    assert page.evaluate('window.vaderMap.map.getFilter("invader-favorites")') is not None

    ui.popup_favorite_button(page, on=True).click()
    expect(ui.popup_favorite_button(page, on=False)).to_be_visible()
    ui.expect_poll(lambda: favorites(page)).to_be([])
    ui.expect_poll(lambda: ui.favorite_ids(page)).to_be([])


def test_popup_mark_toggle_updates_state_and_score(alice_map):
    page = alice_map
    mine = len(d.ALICE_CLAIMED)
    total = len(d.INV)
    expect(ui.banner_count(page)).to_have_text(f'({mine}/{total})')
    ui.open_popup(page, *d.pos('PA_11'))
    expect(ui.popup_mark_button(page, marked=False)).to_have_attribute('aria-pressed', 'false')

    ui.popup_mark_button(page, marked=False).click()
    expect(ui.popup_mark_button(page, marked=True)).to_have_attribute('aria-pressed', 'true')
    expect(ui.banner_count(page)).to_have_text(f'({mine + 1}/{total})')
    assert ui.invader_named(page, 'PA_11')['claimed'] is True

    ui.popup_mark_button(page, marked=True).click()
    expect(ui.popup_mark_button(page, marked=False)).to_be_visible()
    expect(ui.banner_count(page)).to_have_text(f'({mine}/{total})')
    ui.expect_poll(lambda: [u['name'] for u in ui.api_invader(page, 'PA_11')['users']]).to_be([])


def test_marking_keeps_the_favorite(alice_map):
    page = alice_map
    ui.open_popup(page, *d.pos('PA_11'))
    ui.popup_favorite_button(page, on=False).click()
    expect(ui.popup_favorite_button(page, on=True)).to_be_visible()
    ui.popup_mark_button(page, marked=False).click()
    expect(ui.popup_mark_button(page, marked=True)).to_be_visible()
    expect(ui.popup_favorite_button(page, on=True)).to_be_visible()
    assert favorites(page) == ['PA_11']
