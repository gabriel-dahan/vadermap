"""Live navigation along a route: banner, arrival card (Marquer / Passer), detached camera, resume after a reload.
/api/route (Valhalla) is faked; geolocation is driven with context.set_geolocation."""
import pytest
from playwright.sync_api import expect

from . import _data as d, ui
from .test_map_routes import fake_valhalla, poll_requests

pytestmark = pytest.mark.e2e

START = (48.8555, 2.3510)  # ~170 m from PA_11


def start_navigation(page, names):
    requests = fake_valhalla(page)
    ids = ui.invader_db_ids(page)
    route = ui.api_create_route(page, [ids[n] for n in names])
    ui.open_route(page, route['token'])
    ui.route_compute_button(page).click()
    ui.route_start_button(page).click()
    expect(ui.nav_banner(page)).to_be_visible()
    return requests, route


def test_navigation_marks_and_skips_the_next_invaders(context, map_page):
    ui.grant_geolocation(context, *START, accuracy=10)
    page = map_page('alice')
    ui.expect_poll(lambda: ui.user_position(page) is not None).to_be(True)
    requests, route = start_navigation(page, ('PA_11', 'PA_13', 'PA_15'))

    expect(ui.nav_next_name(page)).to_have_text('PA_11')
    poll_requests(page, lambda: requests[-1]['points']).to_be(
        [list(START), *(list(d.pos(n)) for n in ('PA_11', 'PA_13', 'PA_15'))])
    ui.expect_poll(lambda: round(ui.get_view(page)['pitch'])).to_be(45)  # GPS-style camera

    # within 30 m of the next invader: the card, "Marquer" -> out of my view, recomputed from here in the same order
    ui.move_to(context, *d.pos('PA_11'))
    expect(ui.nav_card(page)).to_be_visible()
    expect(ui.nav_card_name(page)).to_have_text('PA_11')
    ui.nav_mark_button(page).click()
    expect(ui.nav_card(page)).to_be_hidden()
    expect(ui.route_stop_names(page)).to_have_text(['PA_13', 'PA_15'])
    poll_requests(page, lambda: requests[-1]['points']).to_be([list(d.pos(n)) for n in ('PA_11', 'PA_13', 'PA_15')])
    expect(ui.nav_next_name(page)).to_have_text('PA_13')

    # "Passer": personal, not marked
    ui.move_to(context, *d.pos('PA_13'))
    expect(ui.nav_card_name(page)).to_have_text('PA_13')
    ui.nav_pass_button(page).click()
    expect(ui.route_stop_names(page)).to_have_text(['PA_15'])
    poll_requests(page, lambda: requests[-1]['points']).to_be([list(d.pos(n)) for n in ('PA_13', 'PA_15')])
    ids = ui.invader_db_ids(page)
    done = ui.api_route(page, route['token'])['done']
    assert {'invader_id': ids['PA_11'], 'kind': 'flashed'} in done
    assert {'invader_id': ids['PA_13'], 'kind': 'skipped'} in done

    # the last one: the navigation ends by itself
    ui.move_to(context, *d.pos('PA_15'))
    ui.nav_mark_button(page).click()
    expect(ui.toast(page).filter(has_text='Itinéraire terminé !')).to_be_visible()
    expect(ui.nav_banner(page)).to_be_hidden()


def test_search_reset_detached_camera_and_resume_after_a_reload(context, map_page):
    ui.grant_geolocation(context, *START, accuracy=10)
    page = map_page('alice')
    ui.expect_poll(lambda: ui.user_position(page) is not None).to_be(True)
    ui.search(page, 'pa1')
    start_navigation(page, ('PA_11', 'PA_13'))
    # iOS "Shake to Undo": the search field was emptied and replaced (no undo history), and still works
    expect(ui.search_box(page)).to_have_value('')
    ui.search(page, 'pa1')
    expect(ui.search_options(page)).to_have_count(7)
    ui.search_box(page).press('Escape')

    ui.drag_map(page)
    expect(ui.nav_recenter_button(page)).to_be_visible()
    ui.nav_recenter_button(page).click()
    expect(ui.nav_recenter_button(page)).to_be_hidden()

    ui.reload_map(page)
    expect(ui.nav_resume_button(page)).to_be_visible()
    expect(ui.nav_banner(page)).to_be_hidden()
    ui.nav_resume_button(page).click()
    expect(ui.nav_banner(page)).to_be_visible()
    expect(ui.nav_next_name(page)).to_have_text('PA_11')

    ui.nav_stop_button(page).click()
    expect(ui.nav_banner(page)).to_be_hidden()
    expect(ui.route_start_button(page)).to_be_visible()
    ui.reload_map(page)
    expect(ui.nav_resume_button(page)).to_be_hidden()
