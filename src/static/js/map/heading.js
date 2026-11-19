// Device compass heading (degrees clockwise from north, 0-360), smoothed with a low-pass filter.
// iOS: `webkitCompassHeading` + a permission requested from a user gesture. Elsewhere: 'deviceorientationabsolute'.

/** Shortest signed angular difference b - a, in (-180, 180]. */
export function angleDelta(a, b) {
    return ((b - a + 540) % 360) - 180;
}

export function normalizeAngle(a) {
    return ((a % 360) + 360) % 360;
}

export class HeadingSource {
    /** @param {(heading:number)=>void} onHeading called with the smoothed heading on each device event */
    constructor(onHeading, { smoothing = 0.25 } = {}) {
        this.onHeading = onHeading;
        this.smoothing = smoothing;
        this.value = null;
        this._handler = null;
        this._event = null;
    }

    /**
     * Requests permission when needed (must be called from a click handler) and starts listening.
     * @returns {Promise<'ok'|'denied'|'unavailable'>}
     */
    async start() {
        if (this._handler) return 'ok';
        if (typeof window.DeviceOrientationEvent === 'undefined') return 'unavailable';
        const DOE = window.DeviceOrientationEvent;
        if (typeof DOE.requestPermission === 'function') {
            try {
                if (await DOE.requestPermission() !== 'granted') return 'denied';
            } catch {
                return 'denied';
            }
        }
        const absolute = 'ondeviceorientationabsolute' in window;
        this._event = absolute ? 'deviceorientationabsolute' : 'deviceorientation';
        this._handler = e => {
            let heading = null;
            if (typeof e.webkitCompassHeading === 'number') heading = e.webkitCompassHeading;
            else if ((absolute || e.absolute) && typeof e.alpha === 'number') heading = 360 - e.alpha;
            if (heading === null || Number.isNaN(heading)) return;
            this.value = this.value === null
                ? normalizeAngle(heading)
                : normalizeAngle(this.value + angleDelta(this.value, heading) * this.smoothing);
            this.onHeading(this.value);
        };
        window.addEventListener(this._event, this._handler);
        return 'ok';
    }

    stop() {
        if (this._handler) window.removeEventListener(this._event, this._handler);
        this._handler = null;
        this.value = null;
    }
}
