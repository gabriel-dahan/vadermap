import re

import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e

PROFILE_ORDER = ['LDN_5', 'PA_10', 'PA_11', 'PA_12', 'PA_13', 'PA_14', 'PA_15', 'PA_16', 'NN']


def cell_labels(page):
    return [t.strip() for t in ui.profile_cells(page).locator('small').all_inner_texts()]


# ----------------------------------------------------------------------------- home

def test_home_lists_users_with_privilege_star(login, base_url):
    page = login('alice')
    expect(page.get_by_text('Collaborateurs')).to_be_visible()
    buttons = ui.home_user_buttons(page)
    texts = [re.sub(r'\s+', ' ', t).strip() for t in buttons.all_inner_texts()]
    assert texts == ['alice (*)', 'bob', 'carol']
    expect(page.get_by_text("possèdent des privilèges spéciaux")).to_be_visible()


def test_home_is_public_and_user_button_opens_the_profile(page, base_url, seed):
    page.goto(base_url)
    page.get_by_role('button', name='bob').click()
    page.wait_for_url(f'{base_url}/user/bob')


def test_home_buttons_navigate(login, base_url):
    page = login('alice')
    page.get_by_role('button', name='Accéder à la carte').click()
    page.wait_for_url(f'{base_url}/map')
    page.go_back()
    page.get_by_role('button', name='Votre profil').click()
    page.wait_for_url(f'{base_url}/user/alice')
    page.go_back()
    page.get_by_role('button', name='Ajouts & Stats').click()
    page.wait_for_url(f'{base_url}/stats')


# ----------------------------------------------------------------------------- profile

def test_profile_grid_shows_every_invader(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/profile')
    page.wait_for_url(f'{base_url}/user/alice')
    assert cell_labels(page) == PROFILE_ORDER
    expect(ui.profile_count_text(page)).to_have_text(f'{len(d.ALICE_CLAIMED)}/{d.TOTAL} invaders')
    expect(page.get_by_role('button', name='Modifier le profil')).to_be_visible()
    expect(page.get_by_role('button', name='Se déconnecter')).to_be_visible()


def test_profile_marked_cells_and_icons(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    for label in ['PA_10', 'PA_12', 'PA_14', 'PA_16']:
        expect(ui.profile_cell_button(page, label)).to_have_class(re.compile('btn-primary'))
    for label in ['PA_11', 'PA_13', 'LDN_5']:
        expect(ui.profile_cell_button(page, label)).to_have_class(re.compile('btn-light'))
    expect(ui.profile_cell_icon(page, 'PA_10')).to_have_attribute('src', '/img/invader-logo-white.png')
    expect(ui.profile_cell_icon(page, 'PA_11')).to_have_attribute('src', '/img/invader-logo.png')
    expect(ui.profile_cell_icon(page, 'PA_12')).to_have_attribute('src', '/img/invader-logo-white-inexistent.png')
    expect(ui.profile_cell_icon(page, 'PA_13')).to_have_attribute('src', '/img/invader-logo-broken.png')
    expect(ui.profile_cell_icon(page, 'PA_14')).to_have_attribute('src', '/img/invader-logo-white-damaged.png')
    expect(ui.profile_cell_icon(page, 'PA_15')).to_have_attribute('src', '/img/invader-logo-damaged.png')


def test_other_users_profile(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/bob')
    expect(ui.profile_count_text(page)).to_have_text(f'{len(d.BOB_CLAIMED)}/{d.TOTAL} invaders')
    expect(ui.profile_cell_button(page, 'LDN_5')).to_have_class(re.compile('btn-primary'))
    expect(ui.profile_cell_button(page, 'PA_12')).to_have_class(re.compile('btn-light'))
    expect(page.get_by_role('button', name='Modifier le profil')).to_have_count(0)


def test_unknown_profile_is_a_404(login, base_url):
    page = login('alice')
    assert page.goto(f'{base_url}/user/nobody').status == 404


def test_profile_search_filters_the_grid(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    ui.profile_search(page, 'pa_1')
    expect(ui.profile_visible_cells(page)).to_have_count(7)
    ui.profile_search(page, 'ldn')
    expect(ui.profile_visible_cells(page)).to_have_count(1)
    ui.profile_search(page, 'NN')
    expect(ui.profile_visible_cells(page)).to_have_count(1)
    ui.profile_search(page, 'zzz')
    expect(ui.profile_visible_cells(page)).to_have_count(0)
    ui.profile_search(page, '')
    expect(ui.profile_visible_cells(page)).to_have_count(d.TOTAL)


def test_profile_mark_and_unmark_from_the_dropdown(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    menu = ui.profile_open_menu(page, 'PA_11')
    menu.get_by_text('Marquer', exact=True).click()
    expect(ui.profile_cell_button(page, 'PA_11')).to_have_class(re.compile('btn-primary'))
    ui.expect_poll(lambda: [u['name'] for u in ui.api_invader(page, 'PA_11')['users']]).to_be(['alice'])

    menu = ui.profile_open_menu(page, 'PA_11')
    menu.get_by_text('Marquer', exact=True).click()
    expect(ui.profile_cell_button(page, 'PA_11')).to_have_class(re.compile('btn-light'))
    ui.expect_poll(lambda: ui.api_invader(page, 'PA_11')['users']).to_be([])


def test_profile_change_state_persists(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    menu = ui.profile_open_menu(page, 'PA_11')
    expect(menu.get_by_text("Modifier l'état")).to_be_visible()
    menu.get_by_text('Abîmé', exact=True).click()
    page.wait_for_load_state()
    expect(ui.profile_cell_icon(page, 'PA_11')).to_have_attribute('src', '/img/invader-logo-damaged.png')
    assert ui.api_invader(page, 'PA_11')['state'] == 3
    menu = ui.profile_open_menu(page, 'PA_11')
    menu.get_by_text('Introuvable', exact=True).click()
    expect(ui.profile_cell_icon(page, 'PA_11')).to_have_attribute('src', '/img/invader-logo-inexistent.png')
    assert ui.api_invader(page, 'PA_11')['state'] == 1


def test_profile_see_on_map_link_targets_the_deep_link(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    menu = ui.profile_open_menu(page, 'PA_11')
    link = menu.get_by_role('link', name='Voir sur la carte')
    lat, lng = d.pos('PA_11')
    expect(link).to_have_attribute('href', f'/map?lat={lat}&lng={lng}')
    link.click()
    page.wait_for_function('window.vaderMapTest !== undefined')
    page.evaluate('window.vaderMapTest.ready')
    expect(ui.popup(page)).to_be_visible()
    assert ui.popup_name(page) == 'PA_11'
    assert page.url.endswith('/map')


def test_profile_by_city_table(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    rows = ui.profile_by_city_rows(page)
    expect(rows).to_have_count(1)  # only cities where the user marked something
    assert [t.strip() for t in rows.first.locator('th, td').all_inner_texts()] == ['PA', '4', '7']
    page.goto(f'{base_url}/user/bob')
    rows = ui.profile_by_city_rows(page)
    expect(rows).to_have_count(2)
    parsed = {tuple(t.strip() for t in rows.nth(i).locator('th, td').all_inner_texts()) for i in range(2)}
    assert parsed == {('PA', '1', '7'), ('LDN', '1', '1')}


def test_profile_logout(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/user/alice')
    page.get_by_role('button', name='Se déconnecter').click()
    page.wait_for_url(re.compile(r'/login'))
    page.goto(f'{base_url}/map')
    assert '/login' in page.url


# ----------------------------------------------------------------------------- stats

def test_stats_graph_is_drawn(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/stats')
    expect(ui.stats_graph(page)).to_be_visible()
    expect(ui.stats_graph(page).locator('.scatterlayer .trace')).to_have_count(1)


def test_stats_logs_and_pagination(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/stats')
    logs = ui.stats_logs(page)
    expect(logs).to_have_count(7)
    expect(logs.first).to_contain_text('Nouveau commentaire sur PA_15 par alice.')
    expect(logs.nth(1)).to_contain_text("PA_12 : bon état devient introuvable (d'après bob).")
    expect(logs.nth(2)).to_contain_text('LDN_5 ajouté par alice.')
    expect(logs.nth(2).get_by_role('link', name='alice')).to_have_attribute('href', '/user/alice')
    lat, lng = d.pos('LDN_5')
    expect(logs.nth(2).get_by_role('link', name='LDN_5')).to_have_attribute('href', f'/map?lat={lat}&lng={lng}')
    expect(ui.stats_previous(page)).to_be_disabled()
    expect(ui.stats_next(page)).to_be_enabled()

    ui.stats_next(page).click()
    expect(logs).to_have_count(4)
    expect(logs.last).to_contain_text('PA_10 ajouté par alice.')
    expect(ui.stats_next(page)).to_be_disabled()
    expect(ui.stats_previous(page)).to_be_enabled()

    ui.stats_previous(page).click()
    expect(logs).to_have_count(7)


def test_stats_log_link_opens_the_map_on_the_invader(login, base_url):
    page = login('alice')
    page.goto(f'{base_url}/stats')
    ui.stats_logs(page).nth(1).get_by_role('link', name='PA_12').click()
    page.wait_for_function('window.vaderMapTest !== undefined')
    page.evaluate('window.vaderMapTest.ready')
    expect(ui.popup(page)).to_be_visible()
    assert ui.popup_name(page) == 'PA_12'


def test_actions_made_on_the_map_appear_in_the_logs(alice_map, base_url):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.open_fiche(alice_map)
    ui.fiche_change_status(alice_map, 'Détruit')
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_11')['state']).to_be(2)
    alice_map.goto(f'{base_url}/stats')
    expect(ui.stats_logs(alice_map).first).to_contain_text("PA_11 : bon état devient détruit (d'après alice).")


# ----------------------------------------------------------------------------- patch note & theme

def test_patchnote_shows_once(page, base_url, seed):
    with page.expect_response('**/api/update-patchnote-seen'):
        ui.login(page, base_url, 'carol', seed['carol'])
    expect(ui.patchnote_modal(page)).to_be_visible()
    expect(ui.patchnote_modal(page)).to_contain_text('Quoi de neuf')
    page.reload()
    page.wait_for_load_state('networkidle')
    expect(ui.patchnote_modal(page)).to_have_count(0)


def test_patchnote_not_shown_when_already_seen(login):
    page = login('alice')
    page.wait_for_load_state('networkidle')
    expect(ui.patchnote_modal(page)).to_have_count(0)


def test_patchnote_on_the_map_page_does_not_break_the_map(page, base_url, seed):
    with page.expect_response('**/api/update-patchnote-seen'):
        ui.login(page, base_url, 'carol', seed['carol'])
    ui.open_map(page, base_url)
    assert len(ui.map_invaders(page)) == d.TOTAL
    ui.open_popup(page, *d.pos('PA_10'))
    assert ui.popup_name(page) == 'PA_10'


def test_theme_switch_persists(login, base_url):
    page = login('alice')
    switch = ui.theme_switch(page)
    assert ui.html_theme(page) == 'dark'
    expect(switch).to_be_checked()
    with page.expect_response('**/api/change-theme'):
        switch.uncheck()
    assert ui.html_theme(page) == 'light'
    page.reload()
    assert ui.html_theme(page) == 'light'
    expect(ui.theme_switch(page)).not_to_be_checked()
    ui.open_map(page, base_url)
    assert ui.html_theme(page) == 'light'
    page.goto(base_url)
    with page.expect_response('**/api/change-theme'):
        ui.theme_switch(page).check()
    page.reload()
    assert ui.html_theme(page) == 'dark'
