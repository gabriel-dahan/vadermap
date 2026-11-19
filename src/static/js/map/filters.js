// Filter chips of the bottom bar. Semantics (applied by VaderMap._matchesFilters): OR inside the claim group,
// OR inside the state group, AND across groups; "Favoris" shows favourites only.

const CHECK = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square"><path d="M3 8.5l3 3 7-7"/></svg>';
const TARGET = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="10" height="10" stroke-dasharray="2 2"/></svg>';
const HEART = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M3 3h3v1h1v1h2V4h1V3h3v1h1v4h-1v1h-1v1h-1v1H9v1H8v1H7v-1H6v-1H5v-1H4V9H3V8H2V4h1z"/></svg>';

/** Every chip, in display order. `value` is what VaderMap.setFilters() understands. */
export const FILTERS = [
    { value: 'claimed', label: 'Marqués', group: 'claim', tone: 'accent', svg: CHECK },
    { value: 'unclaimed', label: 'Non marqués', group: 'claim', tone: 'primary', svg: TARGET },
    { value: 'active', label: 'Bon état', group: 'state', tone: 'ok' },
    { value: 'damaged', label: 'Abîmés', group: 'state', tone: 'damaged' },
    { value: 'broken', label: 'Détruits', group: 'state', tone: 'destroyed' },
    { value: 'inexistent', label: 'Introuvables', group: 'state', tone: 'missing' },
    { value: 'favorite', label: 'Favoris', group: 'fav', tone: 'fav', svg: HEART },
];

export class FilterChips {
    /**
     * @param {import('./vadermap.js').VaderMap} vaderMap
     * @param {HTMLElement} root the `#map-filters` container
     */
    constructor(vaderMap, root) {
        this.vm = vaderMap;
        this.root = root;
        this.chips = new Map(); // value -> button
        this._build();
        this.vm.onFiltersChange(values => this._sync(values));
        this._sync(this.vm.getFilters());
    }

    _build() {
        const root = this.root;
        root.setAttribute('role', 'group');
        root.setAttribute('aria-label', 'Filtres');

        const scroller = document.createElement('div');
        scroller.className = 'vm-filters-scroll';
        let group = null;
        for (const f of FILTERS) {
            if (group !== null && f.group !== group) {
                const sep = document.createElement('span');
                sep.className = 'vm-filters-sep';
                sep.setAttribute('aria-hidden', 'true');
                scroller.append(sep);
            }
            group = f.group;
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `vm-chip vm-tone-${f.tone}`;
            chip.dataset.filter = f.value;
            chip.setAttribute('aria-pressed', 'false');
            const icon = document.createElement('span');
            icon.className = f.svg ? 'vm-chip-icon is-svg' : 'vm-chip-icon';
            icon.setAttribute('aria-hidden', 'true');
            if (f.svg) icon.innerHTML = f.svg;
            chip.append(icon, f.label);
            chip.addEventListener('click', () => this.toggle(f.value));
            this.chips.set(f.value, chip);
            scroller.append(chip);
        }

        this.clearBtn = document.createElement('button');
        this.clearBtn.type = 'button';
        this.clearBtn.className = 'vm-filters-clear vm-btn vm-btn-ghost vm-btn-icon';
        this.clearBtn.title = 'Effacer les filtres';
        this.clearBtn.setAttribute('aria-label', 'Effacer les filtres');
        this.clearBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        this.clearBtn.addEventListener('click', () => {
            this.clear();
            // keep the keyboard focus in the bar once the button hides itself
            this.chips.values().next().value?.focus({ preventScroll: true });
        });

        root.replaceChildren(scroller, this.clearBtn);
        this.scroller = scroller;
        this._watchOverflow();
    }

    /** Fades the edges of the scroller only where there is more to scroll. */
    _watchOverflow() {
        const s = this.scroller;
        const update = () => {
            const max = s.scrollWidth - s.clientWidth;
            s.classList.toggle('fade-start', s.scrollLeft > 2);
            s.classList.toggle('fade-end', max - s.scrollLeft > 2);
        };
        s.addEventListener('scroll', update, { passive: true });
        if ('ResizeObserver' in window) new ResizeObserver(update).observe(s);
        update();
    }

    toggle(value) {
        const current = new Set(this.vm.getFilters());
        if (current.has(value)) current.delete(value); else current.add(value);
        // keep the display order (stable, readable state)
        this.vm.setFilters(FILTERS.map(f => f.value).filter(v => current.has(v)));
    }

    clear() {
        this.vm.setFilters([]);
    }

    _sync(values) {
        const active = new Set(values);
        for (const [value, chip] of this.chips) chip.setAttribute('aria-pressed', String(active.has(value)));
        this.clearBtn.hidden = active.size === 0;
        this.root.classList.toggle('has-active', active.size > 0);
    }
}
