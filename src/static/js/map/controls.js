// Right-hand control column of the map: compass, 2D/3D, base layers, follow mode and zoom buttons.
// Built from the public VaderMap API (setBaseStyle, set3D, resetNorth, onPositionChange...).
import { HeadingSource } from './heading.js';

const NS = 'http://www.w3.org/2000/svg';
const SVG = {
    compass: '<path d="M12 2.5 L16 12 H8 Z" fill="#ff4d5e" stroke="none"/><path d="M12 21.5 L8 12 H16 Z" fill="currentColor" stroke="none" opacity=".8"/>',
    layers: '<path d="M12 3 L2 8.5 L12 14 L22 8.5 Z"/><path d="M2 13 L12 18.5 L22 13"/>',
    follow: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    heading: '<path d="M12 3 L19 20 L12 16 L5 20 Z" fill="currentColor"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8 18h6a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h6"/>',
};

const STYLES = [['plan', 'Plan'], ['sombre', 'Sombre'], ['satellite', 'Satellite']];
const STYLE_HINTS = { plan: 'Rues et bâtiments', sombre: 'Fond sombre', satellite: 'Photos aériennes' };
const FOLLOW_TITLES = {
    off: 'Suivre ma position',
    follow: 'Suivi de la position activé : cliquer pour suivre aussi la boussole',
    heading: 'Suivi avec boussole activé : cliquer pour arrêter le suivi',
};
const HEADING_THROTTLE_MS = 100;
const HEADING_FALLBACK_MS = 2000;

function icon(name) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = SVG[name];
    return svg;
}

export class MapControls {
    /**
     * @param {import('./vadermap.js').VaderMap} vaderMap
     * @param {HTMLElement} root the `#map-controls` container
     * @param {{route?: import('./routing.js').RoutePlanner, streetview?: import('./streetview.js').StreetView}} extras
     */
    constructor(vaderMap, root, { route = null, streetview = null } = {}) {
        this.vm = vaderMap;
        this.route = route;
        this.streetview = streetview;
        this.map = vaderMap.map;
        this.root = root;
        this.followMode = 'off';
        this._lastHeadingUpdate = 0;
        this._gpsHeading = null;
        this.heading = new HeadingSource(h => this._onDeviceHeading(h));
        this._build();
        this._bind();
    }

    _button(name, label, { content, cls = '' } = {}) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `map-ctrl-btn ${cls}`.trim();
        b.dataset.control = name;
        b.title = label;
        b.setAttribute('aria-label', label);
        if (content) b.append(content);
        return b;
    }

    _build() {
        const r = this.root;
        r.setAttribute('role', 'group');
        r.setAttribute('aria-label', 'Contrôles de la carte');

        this.compassBtn = this._button('compass', 'Orienter la carte vers le nord', { content: icon('compass') });
        this.compassIcon = this.compassBtn.querySelector('svg');
        this.btn3d = this._button('3d', 'Passer en 3D');
        this.btn3d.textContent = '3D';
        this.layersBtn = this._button('layers', 'Fond de carte', { content: icon('layers') });
        this.layersBtn.setAttribute('aria-haspopup', 'true');
        this.layersBtn.setAttribute('aria-expanded', 'false');
        this.followBtn = this._button('follow', FOLLOW_TITLES.off, { content: icon('follow') });
        this.followBtn.dataset.follow = 'off';
        this.routeBtn = this._button('route', 'Itinéraire', { content: icon('route') });
        this.routeBadge = document.createElement('span');
        this.routeBadge.className = 'map-ctrl-badge vm-display';
        this.routeBadge.hidden = true;
        this.routeBadge.setAttribute('aria-hidden', 'true');
        this.routeBtn.append(this.routeBadge);
        this.zoomIn = this._button('zoom-in', 'Zoom avant', { content: icon('plus') });
        this.zoomOut = this._button('zoom-out', 'Zoom arrière', { content: icon('minus') });

        this.menu = document.createElement('div');
        this.menu.className = 'map-ctrl-menu vm-menu';
        this.menu.setAttribute('aria-label', 'Fond de carte');
        this.menu.id = 'map-layers-menu';
        this.menu.setAttribute('role', 'menu');
        this.menu.hidden = true;
        this.layersBtn.setAttribute('aria-controls', this.menu.id);
        this.menuItems = {};
        for (const [name, label] of STYLES) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'map-ctrl-menu-item vm-menu-item';
            item.dataset.style = name;
            item.setAttribute('role', 'menuitemradio');
            const swatch = document.createElement('span');
            swatch.className = `map-ctrl-swatch is-${name}`;
            swatch.setAttribute('aria-hidden', 'true');
            const text = document.createElement('span');
            text.className = 'map-ctrl-menu-text';
            const title = document.createElement('span');
            title.className = 'map-ctrl-menu-title';
            title.textContent = label;
            const hint = document.createElement('span');
            hint.className = 'map-ctrl-menu-hint';
            hint.textContent = STYLE_HINTS[name];
            text.append(title, hint);
            item.append(swatch, text);
            item.addEventListener('click', () => {
                this.vm.setBaseStyle(name);
                this._closeMenu();
                this.layersBtn.focus();
            });
            this.menuItems[name] = item;
            this.menu.append(item);
        }
        // Phones: the 2D/3D button is folded into this menu (fewer buttons over the map, see map.css).
        this.menu3d = document.createElement('button');
        this.menu3d.type = 'button';
        this.menu3d.className = 'map-ctrl-menu-item vm-menu-item map-ctrl-menu-3d';
        this.menu3d.setAttribute('role', 'menuitemcheckbox');
        this.menu3d.innerHTML = '<span class="map-ctrl-swatch is-3d" aria-hidden="true">3D</span>'
            + '<span class="map-ctrl-menu-text"><span class="map-ctrl-menu-title">Vue 3D</span>'
            + '<span class="map-ctrl-menu-hint">Inclinaison et bâtiments</span></span>'
            + '<span class="map-ctrl-switch" aria-hidden="true"></span>';
        this.menu3d.addEventListener('click', () => this.vm.set3D(!this.vm.is3D()));
        const sep = document.createElement('div');
        sep.className = 'map-ctrl-menu-sep map-ctrl-menu-3d';
        sep.setAttribute('role', 'separator');
        this.menu.append(sep, this.menu3d);

        // Extras: walking route and street photos (tray / viewer live in routing.js / streetview.js)
        const extraSep = document.createElement('div');
        extraSep.className = 'map-ctrl-menu-sep';
        extraSep.setAttribute('role', 'separator');
        this.menu.append(extraSep);
        const extraItem = (cls, swatch, title, hint, role, withSwitch) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = `map-ctrl-menu-item vm-menu-item ${cls}`;
            item.setAttribute('role', role);
            item.innerHTML = `<span class="map-ctrl-swatch ${swatch}" aria-hidden="true"></span>`
                + `<span class="map-ctrl-menu-text"><span class="map-ctrl-menu-title"></span>`
                + `<span class="map-ctrl-menu-hint"></span></span>`
                + (withSwitch ? '<span class="map-ctrl-switch" aria-hidden="true"></span>' : '<span class="map-ctrl-count vm-display" aria-hidden="true" hidden></span>');
            item.querySelector('.map-ctrl-menu-title').textContent = title;
            item.querySelector('.map-ctrl-menu-hint').textContent = hint;
            return item;
        };
        this.menuRoute = extraItem('map-ctrl-menu-route', 'is-route', 'Itinéraire', 'À pied ou à vélo, à partager', 'menuitem', false);
        this.menuPhotos = extraItem('map-ctrl-menu-photos', 'is-photos', 'Photos de rue (Panoramax)', 'Touchez une ligne', 'menuitemcheckbox', true);
        this.menuPhotos.setAttribute('aria-checked', 'false');
        if (this.route) this.menu.append(this.menuRoute);
        if (this.streetview) this.menu.append(this.menuPhotos);
        if (!this.route && !this.streetview) extraSep.remove();

        const layersWrap = document.createElement('div');
        layersWrap.className = 'map-ctrl-layers';
        layersWrap.append(this.layersBtn, this.menu);

        this.message = document.createElement('div');
        this.message.className = 'map-ctrl-message vm-tip';
        this.message.setAttribute('role', 'status');
        this.message.hidden = true;

        // Two glass groups: view controls, then zoom (desktop only).
        const main = document.createElement('div');
        main.className = 'map-ctrl-group vm-glass';
        main.append(this.compassBtn, this.btn3d, layersWrap, this.followBtn);
        if (this.route) main.append(this.routeBtn);
        const zoom = document.createElement('div');
        zoom.className = 'map-ctrl-group map-ctrl-zoom vm-glass';
        zoom.append(this.zoomIn, this.zoomOut);
        r.append(main, zoom, this.message);
    }

    _bind() {
        const vm = this.vm, map = this.map;

        // Compass: rotated by -bearing (and squashed with the pitch), dimmed at north.
        const updateCompass = () => {
            const bearing = map.getBearing(), pitch = map.getPitch();
            this.compassIcon.style.transform = `perspective(60px) rotateX(${Math.min(pitch, 60) * 0.5}deg) rotateZ(${-bearing}deg)`;
            this.compassBtn.classList.toggle('is-north', Math.abs(bearing) < 0.5);
        };
        map.on('rotate', updateCompass);
        map.on('pitch', updateCompass);
        updateCompass();
        this.compassBtn.addEventListener('click', () => {
            if (this.followMode === 'heading') this._setFollow('follow');
            vm.resetNorth();
        });

        // 2D / 3D
        const sync3d = on => {
            this.btn3d.textContent = on ? '2D' : '3D';
            const label = on ? 'Passer en 2D' : 'Passer en 3D';
            this.btn3d.title = label;
            this.btn3d.setAttribute('aria-label', label);
            this.btn3d.setAttribute('aria-pressed', String(on));
            this.menu3d.setAttribute('aria-checked', String(on));
        };
        vm.on3DChange(sync3d);
        sync3d(vm.is3D());
        this.btn3d.addEventListener('click', () => vm.set3D(!vm.is3D()));

        // Layers menu
        const syncStyle = name => {
            for (const [n, item] of Object.entries(this.menuItems)) {
                item.classList.toggle('active', n === name);
                item.setAttribute('aria-checked', String(n === name));
            }
        };
        vm.onStyleChange(syncStyle);
        syncStyle(vm.getBaseStyle());
        this.layersBtn.addEventListener('click', () => (this.menu.hidden ? this._openMenu() : this._closeMenu()));
        document.addEventListener('pointerdown', e => {
            if (!this.menu.hidden && !this.menu.parentElement.contains(e.target)) this._closeMenu();
        });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && !this.menu.hidden) {
                this._closeMenu();
                this.layersBtn.focus();
            }
        });

        // Route + street photos (menu entries on every screen, a column button on desktop)
        if (this.route) {
            const syncRoute = () => {
                const n = this.route.count, open = this.route.open;
                this.routeBtn.setAttribute('aria-pressed', String(open));
                this.routeBtn.classList.toggle('has-items', n > 0);
                this.routeBadge.hidden = n === 0;
                this.routeBadge.textContent = String(n);
                this.routeBtn.title = n ? `Itinéraire (${n} invader${n > 1 ? 's' : ''})` : 'Itinéraire';
                this.routeBtn.setAttribute('aria-label', this.routeBtn.title);
                const count = this.menuRoute.querySelector('.map-ctrl-count');
                count.hidden = n === 0;
                count.textContent = String(n);
                this.menuRoute.classList.toggle('is-on', open);
                this._syncExtraDot();
            };
            this.route.onChange(syncRoute);
            syncRoute();
            const toggleRoute = () => this.route.setOpen(!this.route.open);
            this.routeBtn.addEventListener('click', toggleRoute);
            this.menuRoute.addEventListener('click', () => {
                this.route.setOpen(true);
                this._closeMenu();
            });
        }
        if (this.streetview) {
            const syncPhotos = () => {
                this.menuPhotos.setAttribute('aria-checked', String(this.streetview.enabled));
                this._syncExtraDot();
            };
            this.streetview.onChange(syncPhotos);
            this.menuPhotos.addEventListener('click', () => {
                this.streetview.toggle();
                this._closeMenu();
            });
            syncPhotos();
        }

        // Zoom (desktop only, hidden by CSS on touch screens)
        this.zoomIn.addEventListener('click', () => map.zoomIn());
        this.zoomOut.addEventListener('click', () => map.zoomOut());

        // Follow mode
        this.followBtn.addEventListener('click', () => this._cycleFollow());
        const exit = e => {
            if (e.originalEvent && this.followMode !== 'off') this._setFollow('off');
        };
        for (const ev of ['movestart', 'rotatestart', 'zoomstart', 'pitchstart']) map.on(ev, exit);
        vm.onPositionChange(pos => this._onPosition(pos));

        // Available only once geolocation works: mirrors the state of the "Centrer" button.
        const centerBtn = document.getElementById('center-to-pos');
        const syncAvailability = () => {
            const off = !centerBtn || centerBtn.disabled;
            this.followBtn.disabled = off;
            clearTimeout(this._unavailableTimer);
            if (off) {
                this.followBtn.title = 'Localisation impossible.';
                // Chromium reports transient errors between fixes: leave follow mode only if it lasts.
                this._unavailableTimer = setTimeout(() => {
                    if (this.followBtn.disabled && this.followMode !== 'off') this._setFollow('off');
                }, 3000);
            } else {
                this.followBtn.title = FOLLOW_TITLES[this.followMode];
            }
        };
        if (centerBtn) {
            new MutationObserver(syncAvailability).observe(centerBtn, { attributes: true, attributeFilter: ['disabled'] });
        }
        syncAvailability();
    }

    /** Dot on the layers button while an extra (street photos, a route in progress) is active. */
    _syncExtraDot() {
        const on = Boolean(this.streetview?.enabled || this.route?.count);
        this.layersBtn.classList.toggle('has-extra', on);
    }

    _openMenu() {
        this.menu.hidden = false;
        this.menu.style.transform = '';
        this.layersBtn.setAttribute('aria-expanded', 'true');
        // keep the (tall) menu between the top bar and the bottom bar
        const r = this.menu.getBoundingClientRect();
        const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--map-top-bar-offset')) || 0) + 8;
        const bottom = window.innerHeight - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--map-bottom-bar-offset')) || 0) - 8;
        let dy = 0;
        if (r.bottom > bottom) dy = bottom - r.bottom;
        if (r.top + dy < top) dy = top - r.top;
        if (dy) this.menu.style.transform = `translateY(${Math.round(dy)}px)`;
        this.menu.style.maxHeight = `${Math.max(200, bottom - top)}px`;
    }

    _closeMenu() {
        this.menu.hidden = true;
        this.layersBtn.setAttribute('aria-expanded', 'false');
    }

    _say(text) {
        this.message.textContent = text;
        this.message.hidden = false;
        clearTimeout(this._messageTimer);
        this._messageTimer = setTimeout(() => { this.message.hidden = true; }, 4500);
    }

    // ------------------------------------------------------------------------------------ follow mode
    // off -> follow (centre follows the position) -> heading (+ bearing follows the compass) -> off

    async _cycleFollow() {
        if (this.followBtn.disabled) return;
        if (this.followMode === 'off') {
            this._setFollow('follow');
        } else if (this.followMode === 'follow') {
            // requestPermission() must run inside this click handler (iOS)
            const result = await this.heading.start();
            if (this.followMode !== 'follow') return; // user moved the map meanwhile
            this._setFollow('heading');
            if (result === 'denied') {
                this._say("Boussole refusée : le cap provient du GPS lorsque vous vous déplacez.");
            } else if (result === 'unavailable') {
                this._say("Boussole indisponible : le cap provient du GPS lorsque vous vous déplacez.");
            } else {
                // Some devices expose the API but never send a heading: fall back to GPS then.
                clearTimeout(this._fallbackTimer);
                this._fallbackTimer = setTimeout(() => {
                    if (this.followMode === 'heading' && this.heading.value === null) {
                        this._say('Boussole indisponible : le cap provient du GPS lorsque vous vous déplacez.');
                    }
                }, HEADING_FALLBACK_MS);
            }
        } else {
            this._setFollow('off');
        }
    }

    /** Leaves follow mode (used by the live navigation, which drives the camera itself). */
    stopFollow() {
        if (this.followMode !== 'off') this._setFollow('off');
    }

    _setFollow(mode) {
        this.followMode = mode;
        this.followBtn.dataset.follow = mode;
        this.followBtn.classList.toggle('active', mode !== 'off');
        this.followBtn.setAttribute('aria-pressed', String(mode !== 'off'));
        this.followBtn.title = this.followBtn.disabled ? 'Localisation impossible.' : FOLLOW_TITLES[mode];
        this.followBtn.replaceChildren(icon(mode === 'heading' ? 'heading' : 'follow'));
        if (mode !== 'heading') {
            this.heading.stop();
            clearTimeout(this._fallbackTimer);
        }
        if (mode !== 'off') this._followCamera({ duration: 400 });
    }

    _followCamera(options) {
        const pos = this.vm.getUserPosition();
        if (!pos) return;
        const camera = { center: [pos.lng, pos.lat], ...options };
        if (this.followMode === 'heading') {
            const h = this.heading.value ?? this._gpsHeading;
            if (h !== null && h !== undefined) camera.bearing = h;
        }
        this.map.easeTo(camera);
    }

    _onPosition(pos) {
        this._gpsHeading = typeof pos.heading === 'number' && !Number.isNaN(pos.heading) ? pos.heading : null;
        if (this.followMode !== 'off') this._followCamera({ duration: 300 });
    }

    _onDeviceHeading() {
        if (this.followMode !== 'heading') return;
        const now = performance.now();
        if (now - this._lastHeadingUpdate < HEADING_THROTTLE_MS) return;
        this._lastHeadingUpdate = now;
        this._followCamera({ duration: HEADING_THROTTLE_MS, easing: t => t });
    }
}
