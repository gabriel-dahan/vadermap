import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e


def test_banner_texts(alice_map):
    expect(ui.banner(alice_map)).to_contain_text('Connecté en tant que alice')
    expect(ui.banner_count(alice_map)).to_have_text(f'({len(d.ALICE_CLAIMED)}/{d.TOTAL})')


def test_banner_count_for_another_user(bob_map):
    expect(ui.banner(bob_map)).to_contain_text('Connecté en tant que bob')
    expect(ui.banner_count(bob_map)).to_have_text(f'({len(d.BOB_CLAIMED)}/{d.TOTAL})')


def test_logo_links_to_home(alice_map, base_url):
    ui.banner_home_link(alice_map).click()
    alice_map.wait_for_url(f'{base_url}/')
    expect(alice_map.get_by_role('heading', name='VaderMap')).to_be_visible()


def test_username_links_to_the_profile(alice_map, base_url):
    ui.banner_profile_link(alice_map, 'alice').click()
    alice_map.wait_for_url(f'{base_url}/user/alice')
    expect(alice_map.get_by_role('heading', name='alice')).to_be_visible()


def test_map_attribution(alice_map):
    expect(ui.attribution(alice_map)).to_contain_text('OpenStreetMap')


def test_map_page_theme_follows_the_user_setting(alice_map):
    assert ui.html_theme(alice_map) == 'dark'  # alice's theme is 0 (dark)


def test_map_requires_login(page, base_url):
    page.goto(f'{base_url}/map')
    assert '/login' in page.url


def test_banner_count_follows_claims_and_additions(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.open_fiche(alice_map)
    ui.fiche_claim_button(alice_map, marked=False).click()
    expect(ui.banner_count(alice_map)).to_have_text(f'({len(d.ALICE_CLAIMED) + 1}/{d.TOTAL})')
    ui.fiche_close(alice_map)
    ui.expect_no_modal(alice_map)
    ui.trigger_add(alice_map, 48.9, 2.4)
    ui.fill_city_id(alice_map, 'PA', 30)
    expect(ui.banner_count(alice_map)).to_have_text(f'({len(d.ALICE_CLAIMED) + 2}/{d.TOTAL + 1})')
