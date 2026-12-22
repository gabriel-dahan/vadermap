import re

import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e


def open_fiche(page, full_id):
    ui.open_popup(page, *d.pos(full_id))
    ui.open_fiche(page)


def users(page):
    return [t.strip() for t in ui.fiche_users(page).all_inner_texts()]


def test_fiche_content(alice_map):
    open_fiche(alice_map, 'PA_10')
    expect(ui.modal_title(alice_map)).to_have_text("Fiche d'identité de PA_10")
    expect(ui.fiche_image(alice_map)).to_have_attribute('src', '/img/invader-logo.png')
    expect(ui.fiche_status(alice_map)).to_have_text('bon état')
    expect(ui.fiche_status_icon(alice_map)).to_have_attribute('src', re.compile(r'invader-logo-white\.png$'))
    expect(ui.fiche_claim_button(alice_map)).to_have_text('Ne plus marquer')
    assert users(alice_map) == ['alice', 'bob']
    expect(ui.fiche_users(alice_map).first.get_by_role('link')).to_have_attribute('href', '/user/alice')


def test_fiche_of_an_unnamed_invader(alice_map):
    open_fiche(alice_map, 'None_None')
    expect(ui.modal_title(alice_map)).to_have_text("Fiche d'identité de Non nommé")
    expect(ui.fiche_image(alice_map)).to_have_attribute('src', re.compile(r'invader-logo-white-inexistent\.png$|invader-logo-inexistent\.png$'))


def test_fiche_coordinates_date_and_relative_time(alice_map):
    open_fiche(alice_map, 'PA_10')
    expect(ui.fiche_coordinates(alice_map)).to_have_value('48.8566,2.3522')
    expect(ui.fiche_copy_button(alice_map)).to_be_visible()
    items = ui.fiche_date_items(alice_map)
    expect(items.nth(0)).to_contain_text(re.compile(r'\d{1,2}/\d{1,2}/\d{4}'))
    expect(items.nth(1)).to_have_text('Ajouté il y a 2 jour(s).')
    ui.fiche_copy_button(alice_map).click()
    expect(ui.toast(alice_map)).to_have_text('Coordonnées copiées')


def test_favorite_button_toggles_and_filters(alice_map):
    page = alice_map
    open_fiche(page, 'PA_10')
    btn = ui.fiche_favorite_button(page)
    expect(btn).to_have_attribute('aria-pressed', 'false')
    expect(btn).to_have_accessible_name('Ajouter aux favoris')
    btn.click()
    expect(btn).to_have_attribute('aria-pressed', 'true')
    expect(btn).to_have_accessible_name('Retirer des favoris')
    ui.expect_poll(lambda: len(ui.favorite_ids(page))).to_be(1)
    assert [i['full_id'] for i in ui.map_invaders(page) if i['favorite']] == ['PA_10']

    page.reload()
    page.evaluate('window.vaderMapTest.ready')
    ui.set_filters(page, 'Favoris')
    ui.expect_poll(lambda: {i['full_id'] for i in ui.map_invaders(page)}).to_be({'PA_10'})


def test_claim_and_unclaim_toggle(alice_map):
    open_fiche(alice_map, 'PA_11')
    assert users(alice_map) == []
    expect(ui.fiche_claim_button(alice_map, marked=False)).to_be_visible()

    ui.fiche_claim_button(alice_map, marked=False).click()
    expect(ui.fiche_claim_button(alice_map, marked=True)).to_be_visible()
    assert users(alice_map) == ['alice']
    ui.expect_poll(lambda: [u['name'] for u in ui.api_invader(alice_map, 'PA_11')['users']]).to_be(['alice'])
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_11')['icon']).to_be('invader-logo-white.png')
    assert ui.invader_named(alice_map, 'PA_11')['claimed'] is True

    ui.fiche_claim_button(alice_map, marked=True).click()
    expect(ui.fiche_claim_button(alice_map, marked=False)).to_be_visible()
    assert users(alice_map) == []
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_11')['users']).to_be([])
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_11')['icon']).to_be('invader-logo.png')


def test_unclaim_keeps_other_users(alice_map):
    open_fiche(alice_map, 'PA_10')
    ui.fiche_claim_button(alice_map, marked=True).click()
    expect(ui.fiche_claim_button(alice_map, marked=False)).to_be_visible()
    assert users(alice_map) == ['bob']
    ui.expect_poll(lambda: [u['name'] for u in ui.api_invader(alice_map, 'PA_10')['users']]).to_be(['bob'])


def test_delete_button_visible_for_privileged_user_everywhere(alice_map):
    # alice has privileges >= 1: also on LDN_5 that is claimed (owned) by bob only
    open_fiche(alice_map, 'LDN_5')
    expect(ui.fiche_delete_button(alice_map)).to_be_visible()


def test_delete_button_visible_for_the_owner(bob_map):
    open_fiche(bob_map, 'LDN_5')  # bob is users[0]
    expect(ui.fiche_delete_button(bob_map)).to_be_visible()


def test_delete_button_hidden_for_a_non_owner_without_privileges(bob_map):
    open_fiche(bob_map, 'PA_10')  # added by alice, bob is only the second user
    expect(ui.fiche_claim_button(bob_map)).to_be_visible()
    expect(ui.fiche_delete_button(bob_map)).to_have_count(0)


def test_add_a_comment(alice_map):
    open_fiche(alice_map, 'PA_11')
    expect(ui.fiche_comment(alice_map).get_by_role('button', name='Ajouter un commentaire')).to_be_visible()
    ui.fiche_set_comment(alice_map, 'Derrière le café')
    expect(ui.fiche_comment(alice_map)).to_contain_text('Derrière le café')
    expect(ui.fiche_comment(alice_map)).to_contain_text('Commentaire')
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_11')['comment']).to_be('Derrière le café')


def test_edit_an_existing_comment(alice_map):
    open_fiche(alice_map, 'PA_15')
    expect(ui.fiche_comment(alice_map)).to_contain_text('Au dessus de la porte')
    ui.fiche_set_comment(alice_map, 'À gauche du porche')
    expect(ui.fiche_comment(alice_map)).to_contain_text('À gauche du porche')
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_15')['comment']).to_be('À gauche du porche')
    # the comment dialog was pre-filled with the old comment
    ui.fiche_close(alice_map)
    open_fiche(alice_map, 'PA_15')
    expect(ui.fiche_comment(alice_map)).to_contain_text('À gauche du porche')


def test_comment_dialog_is_prefilled_and_can_be_cancelled(alice_map):
    open_fiche(alice_map, 'PA_15')
    ui.modal(alice_map).get_by_role('button', name='modifier').click()
    expect(ui.modal(alice_map).locator('textarea')).to_have_value('Au dessus de la porte')
    ui.modal_cancel(alice_map).click()  # "Retour"
    expect(ui.modal_title(alice_map)).to_contain_text("Fiche d'identité")
    assert ui.api_invader(alice_map, 'PA_15')['comment'] == 'Au dessus de la porte'


def test_change_state_updates_fiche_icon_and_persists(alice_map):
    open_fiche(alice_map, 'PA_11')
    ui.fiche_change_status(alice_map, 'Abîmé')
    expect(ui.fiche_status(alice_map)).to_have_text('abîmé')
    expect(ui.fiche_status_icon(alice_map)).to_have_attribute('src', re.compile(r'invader-logo-damaged\.png$'))
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_11')['state']).to_be(3)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_11')['icon']).to_be('invader-logo-damaged.png')


@pytest.mark.parametrize('label,state,text', [
    ('Introuvable', 1, 'introuvable'), ('Détruit', 2, 'détruit'), ('Bon état', 0, 'bon état')])
def test_change_state_every_option(alice_map, label, state, text):
    open_fiche(alice_map, 'PA_15')  # starts abîmé
    ui.fiche_change_status(alice_map, label)
    expect(ui.fiche_status(alice_map)).to_have_text(text)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_15')['state']).to_be(state)


def test_change_state_dialog_lists_states_and_can_be_cancelled(alice_map):
    open_fiche(alice_map, 'PA_15')
    ui.modal(alice_map).get_by_role('button', name="Changer l'état").click()
    expect(ui.modal_title(alice_map)).to_contain_text('Modifier le statut de PA_15')
    options = ui.modal(alice_map).get_by_role('radio')
    assert options.all_inner_texts() == ['Bon état', 'Introuvable', 'Détruit', 'Abîmé']
    expect(ui.modal_state_option(alice_map, 'Abîmé')).to_have_attribute('aria-checked', 'true')  # current state
    expect(ui.modal_state_option(alice_map, 'Bon état')).to_have_attribute('aria-checked', 'false')
    ui.modal_state_option(alice_map, 'Détruit').click()  # selecting without validating changes nothing
    ui.modal_cancel(alice_map).click()
    expect(ui.modal_title(alice_map)).to_contain_text("Fiche d'identité")
    expect(ui.fiche_status(alice_map)).to_have_text('abîmé')
    assert ui.api_invader(alice_map, 'PA_15')['state'] == 3


def test_delete_with_confirmation_removes_the_invader(alice_map):
    open_fiche(alice_map, 'PA_11')
    ui.fiche_delete(alice_map)
    ui.expect_no_modal(alice_map)  # the confirmation closes the fiche too
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_11')).to_be(None)
    assert ui.api_invader(alice_map, 'PA_11') is None
    assert len(ui.map_invaders(alice_map)) == d.TOTAL - 1


def test_delete_confirmation_text_and_cancel(alice_map):
    open_fiche(alice_map, 'PA_11')
    ui.fiche_delete(alice_map, confirm=False)
    expect(ui.modal_title(alice_map)).to_contain_text("Fiche d'identité")
    assert ui.api_invader(alice_map, 'PA_11') is not None
    ui.fiche_delete_button(alice_map).click()
    expect(ui.modal_body(alice_map)).to_contain_text("Confirmez-vous la suppression de l'invader PA_11")
    expect(ui.modal_body(alice_map)).to_contain_text('irréversible')
    ui.modal_cancel(alice_map).click()
    assert len(ui.map_invaders(alice_map)) == d.TOTAL


def test_fiche_close_button(alice_map):
    open_fiche(alice_map, 'PA_10')
    ui.fiche_close(alice_map)
    ui.expect_no_modal(alice_map)


def test_nested_dialog_stacks_above_the_fiche_and_escape_closes_only_it(alice_map):
    open_fiche(alice_map, 'PA_15')
    ui.modal(alice_map).get_by_role('button', name="Changer l'état").click()
    expect(ui.modal_title(alice_map)).to_contain_text('Modifier le statut')
    expect(ui.dialogs(alice_map)).to_have_count(2)  # the fiche stays open underneath
    alice_map.keyboard.press('Escape')
    expect(ui.dialogs(alice_map)).to_have_count(1)
    expect(ui.modal_title(alice_map)).to_contain_text("Fiche d'identité")
    alice_map.keyboard.press('Escape')
    ui.expect_no_modal(alice_map)
