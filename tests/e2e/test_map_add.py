import pytest
from playwright.sync_api import expect

from . import _data as d, ui

pytestmark = pytest.mark.e2e

NEW = (48.9000, 2.4000)


def test_add_dialog_content(alice_map):
    ui.trigger_add(alice_map, *NEW)
    expect(ui.modal_title(alice_map)).to_have_text("Ajouter l'invader n°10 ?")
    expect(ui.modal_select(alice_map)).to_have_value('PA')  # default city
    assert sorted(ui.modal_select(alice_map).locator('option').all_inner_texts()) == ['LDN', 'LIL', 'PA']
    expect(ui.modal_body(alice_map)).to_contain_text("Si possible, donnez son identifiant")
    ui.modal_cancel(alice_map).click()
    ui.expect_no_modal(alice_map)
    assert len(ui.map_invaders(alice_map)) == d.TOTAL


def test_add_with_a_valid_id(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'PA', 20)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_20') is not None).to_be(True)
    marker = ui.invader_named(alice_map, 'PA_20')
    assert (marker['lat'], marker['lng']) == NEW
    assert marker['claimed'] is True  # the adder owns it
    stored = ui.api_invader(alice_map, 'PA_20')
    assert (stored['lat'], stored['lng']) == NEW
    assert [u['name'] for u in stored['users']] == ['alice']
    assert len(ui.map_invaders(alice_map)) == d.TOTAL + 1


def test_added_invader_has_the_next_number_in_its_popup(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'LDN', 7)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'LDN_7') is not None).to_be(True)
    ui.open_popup(alice_map, *NEW)
    assert ui.popup_name(alice_map) == 'LDN_7'
    assert ui.popup_number(alice_map) == d.TOTAL + 1


def test_add_id_beyond_the_city_maximum_shows_an_inline_error(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'PA', 1501)
    # the dialog stays open with the message under the field, so the id can be corrected
    expect(ui.modal_field_error(alice_map)).to_contain_text('supérieur')
    expect(ui.modal_field_error(alice_map)).to_contain_text('1500 à Paris')
    assert len(ui.api_map(alice_map)) == d.TOTAL
    ui.modal_input(alice_map).fill('20')
    expect(ui.modal_field_error(alice_map)).to_have_count(0)  # editing the field clears the error
    ui.modal_validate(alice_map).click()
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_20') is not None).to_be(True)


def test_add_id_zero_shows_an_inline_error(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'PA', 0)
    expect(ui.modal_field_error(alice_map)).to_contain_text('inférieur à 1')
    expect(ui.modal_title(alice_map)).to_have_text("Ajouter l'invader n°10 ?")
    assert len(ui.api_map(alice_map)) == d.TOTAL


def test_add_lil_zero_is_allowed(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'LIL', 0)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'LIL_0') is not None).to_be(True)


def test_add_existing_id_offers_to_move_it(alice_map):
    old = d.pos('PA_11')
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'PA', 11)
    expect(ui.modal_title(alice_map)).to_have_text("Déplacer l'invader PA_11 ?")
    expect(ui.modal_body(alice_map)).to_contain_text("L'invader PA_11 existe déjà, voulez-vous le déplacer ?")
    ui.modal_validate(alice_map).click()

    ui.expect_poll(lambda: (ui.invader_named(alice_map, 'PA_11') or {}).get('lat')).to_be(NEW[0])
    moved = ui.invader_named(alice_map, 'PA_11')
    assert (moved['lat'], moved['lng']) == NEW
    assert (moved['lat'], moved['lng']) != old
    assert ui.invader_at(alice_map, *old) is None
    assert len(ui.api_map(alice_map)) == d.TOTAL  # moved, not duplicated
    stored = ui.api_invader(alice_map, 'PA_11')
    assert (stored['lat'], stored['lng']) == NEW


def test_move_can_be_cancelled(alice_map):
    ui.trigger_add(alice_map, *NEW)
    ui.fill_city_id(alice_map, 'PA', 11)
    expect(ui.modal_title(alice_map)).to_have_text("Déplacer l'invader PA_11 ?")
    ui.modal_cancel(alice_map).click()
    ui.expect_no_modal(alice_map)
    stored = ui.api_invader(alice_map, 'PA_11')
    assert (stored['lat'], stored['lng']) == d.pos('PA_11')


# --- The add gesture (design change of the MapLibre version: a plain click/tap no longer adds) ---------------

def near(lat, lng, expected, tol=1e-4):
    return abs(lat - expected[0]) < tol and abs(lng - expected[1]) < tol


def test_right_click_opens_the_add_dialog_at_that_position(alice_map):
    ui.set_view(alice_map, *NEW, 17)
    ui.right_click_map(alice_map, *ui.map_center_point(alice_map))
    expect(ui.modal_title(alice_map)).to_have_text("Ajouter l'invader n°10 ?")
    ui.fill_city_id(alice_map, 'PA', 21)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_21') is not None).to_be(True)
    stored = ui.api_invader(alice_map, 'PA_21')
    assert near(stored['lat'], stored['lng'], NEW)
    ui.expect_poll(lambda: ui.invader_named(alice_map, 'PA_21') is not None).to_be(True)


def test_plain_click_does_not_open_the_add_dialog(alice_map):
    ui.set_view(alice_map, *NEW, 17)
    ui.click_map(alice_map, *ui.map_center_point(alice_map))
    ui.settle(alice_map)
    ui.expect_no_modal(alice_map)
    assert len(ui.api_map(alice_map)) == d.TOTAL


def test_long_press_opens_the_add_dialog_at_that_position(alice_map):
    ui.set_view(alice_map, *NEW, 17)
    ui.touch_press_map(alice_map, *ui.map_center_point(alice_map), duration_ms=800)
    expect(ui.modal_title(alice_map)).to_have_text("Ajouter l'invader n°10 ?")
    ui.settle(alice_map)
    expect(ui.dialogs(alice_map)).to_have_count(1)  # one dialog: the browser's own long-press menu is ignored
    ui.fill_city_id(alice_map, 'PA', 22)
    ui.expect_poll(lambda: ui.api_invader(alice_map, 'PA_22') is not None).to_be(True)
    stored = ui.api_invader(alice_map, 'PA_22')
    assert near(stored['lat'], stored['lng'], NEW)


def test_short_tap_does_not_open_the_add_dialog(alice_map):
    ui.set_view(alice_map, *NEW, 17)
    ui.touch_press_map(alice_map, *ui.map_center_point(alice_map), duration_ms=150)
    ui.settle(alice_map)
    ui.expect_no_modal(alice_map)


def test_long_press_is_cancelled_when_the_finger_moves(alice_map):
    ui.set_view(alice_map, *NEW, 17)
    ui.touch_press_map(alice_map, *ui.map_center_point(alice_map), duration_ms=800, move_by=40)
    ui.settle(alice_map)
    ui.expect_no_modal(alice_map)
