import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e


def test_popup_of_a_named_invader(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_10'))
    expect(ui.popup(alice_map)).to_be_visible()
    assert ui.popup_name(alice_map) == 'PA_10'
    assert ui.popup_number(alice_map) == d.number('PA_10') == 1
    expect(ui.popup_info_button(alice_map)).to_be_visible()


def test_popup_image_src_is_filled(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_10'))
    expect(ui.popup_image(alice_map)).to_have_attribute('src', '/img/invader-logo.png')


def test_popup_of_an_unnamed_invader(alice_map):
    ui.open_popup(alice_map, *d.pos('None_None'))
    assert ui.popup_name(alice_map) == 'Non nommé'
    assert ui.popup_number(alice_map) == 7
    expect(ui.popup_image(alice_map)).to_have_attribute('src', '')


def test_popup_number_follows_database_order(alice_map):
    ui.open_popup(alice_map, *d.pos('LDN_5'))
    assert ui.popup_name(alice_map) == 'LDN_5'
    assert ui.popup_number(alice_map) == 9


def test_popup_opens_when_the_invader_is_clustered(alice_map):
    ui.set_view(alice_map, *d.PARIS, 10)
    ui.open_popup(alice_map, *d.pos('PA_13'))
    assert ui.popup_name(alice_map) == 'PA_13'
    assert ui.get_view(alice_map)['zoom'] >= 10


def test_rename_to_a_valid_id(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.rename(alice_map, 'LDN', 20)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'LDN_20') is not None).to_be(True)
    assert ui.api_invader(alice_map, 'PA_11') is None
    inv = ui.api_invader(alice_map, 'LDN_20')
    assert (inv['city'], inv['inv_id']) == ('LDN', 20)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'LDN_20') is not None).to_be(True)
    ui.open_popup(alice_map, *d.pos('PA_11'))
    assert ui.popup_name(alice_map) == 'LDN_20'


def test_rename_dialog_content_and_cancel(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.click_popup_name(alice_map)
    expect(ui.modal_title(alice_map)).to_contain_text("Modifier l'invader PA_11")
    expect(ui.modal_select(alice_map)).to_have_value('PA')
    expect(ui.modal_input(alice_map)).to_have_value('11')
    ui.modal_cancel(alice_map).click()
    ui.expect_no_modal(alice_map)
    assert ui.api_invader(alice_map, 'PA_11') is not None


def test_rename_unnamed_invader(alice_map):
    ui.open_popup(alice_map, *d.pos('None_None'))
    ui.rename(alice_map, 'PA', 42)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_42') is not None).to_be(True)


def test_rename_above_city_maximum_shows_an_inline_error(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.rename(alice_map, 'PA', 1501)
    expect(ui.modal_field_error(alice_map)).to_contain_text('supérieur')
    expect(ui.modal_field_error(alice_map)).to_contain_text('1500 à Paris')
    assert ui.api_invader(alice_map, 'PA_11') is not None
    assert ui.api_invader(alice_map, 'PA_1501') is None


def test_rename_to_an_existing_id_is_refused(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.rename(alice_map, 'PA', 10)
    expect(ui.modal_body(alice_map)).to_contain_text("L'invader PA_10 existe déjà.")
    ui.modal(alice_map).get_by_role('button', name='Fermer').click()
    assert ui.api_invader(alice_map, 'PA_11') is not None


def test_rename_lil_zero_special_case(alice_map):
    ui.open_popup(alice_map, *d.pos('None_None'))
    ui.rename(alice_map, 'LIL', 0)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'LIL_0') is not None).to_be(True)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'LIL_0') is not None).to_be(True)  # the map reloaded its data
    ui.open_popup(alice_map, *d.pos('None_None'))
    assert ui.popup_name(alice_map) == 'LIL_0'


def test_rename_lil_above_max_minus_one_shows_an_inline_error(alice_map):
    ui.open_popup(alice_map, *d.pos('None_None'))
    ui.rename(alice_map, 'LIL', 300)
    expect(ui.modal_field_error(alice_map)).to_contain_text('299 à Lille')
    assert ui.api_invader(alice_map, 'LIL_300') is None


def test_zero_is_invalid_outside_lil(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.rename(alice_map, 'PA', 0)
    expect(ui.modal_field_error(alice_map)).to_contain_text('inférieur à 1')


def test_clicking_an_invader_icon_opens_its_popup(alice_map):
    ui.set_view(alice_map, *d.pos('LDN_5'), 17)  # a lone invader, now at the centre of the map
    ui.click_map(alice_map, *ui.map_center_point(alice_map))
    expect(ui.popup(alice_map)).to_be_visible()
    assert ui.popup_name(alice_map) == 'LDN_5'
    ui.expect_no_modal(alice_map)  # a click on an icon never starts "add an invader"


def test_clicking_the_empty_map_closes_the_popup(alice_map):
    ui.open_popup(alice_map, *d.pos('LDN_5'))
    expect(ui.popup(alice_map)).to_be_visible()
    x, y = ui.map_center_point(alice_map)
    ui.click_map(alice_map, x - 300, y + 200)
    expect(ui.popups(alice_map)).to_have_count(0)
    ui.expect_no_modal(alice_map)


def test_only_one_popup_at_a_time(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_10'))
    ui.open_popup(alice_map, *d.pos('LDN_5'))
    expect(ui.popups(alice_map)).to_have_count(1)
    assert ui.popup_name(alice_map) == 'LDN_5'


def test_open_popup_is_refreshed_after_a_rename_not_duplicated(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.rename(alice_map, 'LDN', 21)
    ui.expect_poll(lambda: ui.popup_name(alice_map)).to_be('LDN_21')
    expect(ui.popups(alice_map)).to_have_count(1)


def test_popup_closes_when_its_invader_is_deleted(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_11'))
    ui.open_fiche(alice_map)
    ui.fiche_delete(alice_map)
    ui.expect_no_modal(alice_map)
    expect(ui.popups(alice_map)).to_have_count(0)


def test_popup_closes_when_its_invader_gets_clustered(alice_map):
    ui.open_popup(alice_map, *d.pos('PA_13'))
    expect(ui.popup(alice_map)).to_be_visible()
    ui.set_view(alice_map, *d.pos('PA_13'), 10)
    expect(ui.popups(alice_map)).to_have_count(0)
