import pytest
from . import _data as d, ui

pytestmark = pytest.mark.e2e
OUT = '/private/tmp/claude-501/-Users-gdev-Documents-dev-vadermap/90b38965-929c-48e5-83a0-9627a1309f2d/scratchpad/phase3-dialog'


@pytest.mark.parametrize('theme', ['dark', 'light'])
@pytest.mark.parametrize('size', [(1280, 800), (390, 844)])
def test_shots(alice_map, theme, size):
    p = alice_map
    p.set_viewport_size({'width': size[0], 'height': size[1]})
    p.evaluate(f"document.documentElement.setAttribute('data-bs-theme','{theme}')")
    tag = f'{size[0]}-{theme}'
    ui.open_popup(p, *d.pos('PA_15'))
    ui.open_fiche(p)
    p.wait_for_timeout(700)
    p.screenshot(path=f'{OUT}-fiche-{tag}.png')
    p.evaluate("document.querySelector('dialog.vm-dialog .vm-dialog__body').scrollTo(0, 9999)")
    p.wait_for_timeout(200)
    p.screenshot(path=f'{OUT}-fiche-scrolled-{tag}.png')
    p.evaluate("document.querySelector('dialog.vm-dialog .vm-dialog__body').scrollTo(0, 0)")
    p.get_by_role('button', name="Changer l'état").click()
    p.wait_for_timeout(500)
    p.screenshot(path=f'{OUT}-status-{tag}.png')
    p.keyboard.press('Escape')
    p.keyboard.press('Escape')
    ui.expect_no_modal(p)
    ui.trigger_add(p, 48.9, 2.4)
    p.wait_for_timeout(400)
    ui.fill_city_id(p, 'PA', 1501)
    p.wait_for_timeout(300)
    p.screenshot(path=f'{OUT}-add-error-{tag}.png')
