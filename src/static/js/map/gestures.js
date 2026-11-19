// "Add an invader" gesture: right-click (desktop) or long-press (touch). A plain click/tap never adds.
import { LONG_PRESS_MS, LONG_PRESS_TOLERANCE_PX } from './config.js';

/** Brings a longitude back into [-180, 180] only when needed (LngLat.wrap() adds float noise: 2.4 -> 2.39999...). */
const wrapped = lngLat => (lngLat.lng < -180 || lngLat.lng > 180 ? lngLat.wrap() : lngLat);

const TOUCH_GRACE_MS = 800; // ignore mouse-compat events (contextmenu, click) right after a touch

/**
 * Calls `onAdd(lngLat)` on a right-click without drag (a right-drag rotates the map) or on a still
 * one-finger long-press. `isSuppressed()` tells the map's click handler to ignore the click that may
 * follow a long-press.
 */
export class AddGesture {
    constructor(map, onAdd) {
        this.map = map;
        this.onAdd = onAdd;
        this._rightDown = null;   // {x, y, bearing, pitch} while the right button is held
        this._pendingMenu = null; // contextmenu received while the right button is still held
        this._press = null;       // {x, y, timer} running long-press
        this._lastRightClickStill = undefined; // Windows: result of the mouseup that precedes contextmenu
        this._lastTouch = 0;
        this._suppressUntil = 0;

        const el = map.getCanvasContainer();
        el.addEventListener('mousedown', e => this._onMouseDown(e));
        window.addEventListener('mouseup', e => this._onMouseUp(e), true);
        el.addEventListener('touchstart', e => this._onTouchStart(e), { passive: true });
        el.addEventListener('touchmove', e => this._onTouchMove(e), { passive: true });
        el.addEventListener('touchend', () => this._onTouchEnd(), { passive: true });
        el.addEventListener('touchcancel', () => this._onTouchEnd(), { passive: true });
        map.on('contextmenu', e => this._onContextMenu(e));
    }

    /** True right after a long-press fired (the click/contextmenu that may follow must be ignored). */
    isSuppressed() {
        return Date.now() < this._suppressUntil;
    }

    _touchRecently() {
        return this._press !== null || Date.now() - this._lastTouch < TOUCH_GRACE_MS;
    }

    // --- right-click -------------------------------------------------------------------------------

    _onMouseDown(e) {
        if (e.button !== 2) return;
        this._rightDown = { x: e.clientX, y: e.clientY, bearing: this.map.getBearing(), pitch: this.map.getPitch() };
        this._pendingMenu = null;
        this._lastRightClickStill = undefined;
    }

    _onMouseUp(e) {
        if (e.button !== 2 || !this._rightDown) return;
        const down = this._rightDown;
        this._rightDown = null;
        const still = Math.hypot(e.clientX - down.x, e.clientY - down.y) <= LONG_PRESS_TOLERANCE_PX
            && this.map.getBearing() === down.bearing && this.map.getPitch() === down.pitch;
        this._lastRightClickStill = still;
        const pending = this._pendingMenu;
        this._pendingMenu = null;
        if (pending && still) this.onAdd(pending);
    }

    _onContextMenu(e) {
        e.originalEvent?.preventDefault?.();
        if (this._touchRecently() || this.isSuppressed()) return; // long-press is handled by the touch path
        const lngLat = wrapped(e.lngLat);
        if (this._rightDown) {
            // macOS/Linux: contextmenu comes on mousedown; wait for mouseup to tell a click from a rotation.
            this._pendingMenu = lngLat;
        } else if (!e.originalEvent || this._lastRightClickStill !== false) {
            // Windows (contextmenu after mouseup), keyboard menu key, or a synthetic event.
            this.onAdd(lngLat);
        }
        this._lastRightClickStill = undefined;
    }

    // --- long-press --------------------------------------------------------------------------------

    _onTouchStart(e) {
        this._lastTouch = Date.now();
        this._cancelPress();
        if (e.touches.length !== 1) return; // a second finger cancels (pinch/rotate)
        const t = e.touches[0];
        const x = t.clientX, y = t.clientY;
        const timer = setTimeout(() => this._firePress(x, y), LONG_PRESS_MS);
        this._press = { x, y, timer };
    }

    _onTouchMove(e) {
        this._lastTouch = Date.now();
        if (!this._press) return;
        const t = e.touches[0];
        if (e.touches.length !== 1
            || Math.hypot(t.clientX - this._press.x, t.clientY - this._press.y) > LONG_PRESS_TOLERANCE_PX) {
            this._cancelPress();
        }
    }

    _onTouchEnd() {
        this._lastTouch = Date.now();
        this._cancelPress();
    }

    _cancelPress() {
        if (this._press) clearTimeout(this._press.timer);
        this._press = null;
    }

    _firePress(x, y) {
        this._press = null;
        this._lastTouch = Date.now();
        this._suppressUntil = Date.now() + TOUCH_GRACE_MS;
        const rect = this.map.getCanvasContainer().getBoundingClientRect();
        this.onAdd(wrapped(this.map.unproject([x - rect.left, y - rect.top])));
    }
}
