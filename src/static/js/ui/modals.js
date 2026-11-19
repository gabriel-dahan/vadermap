// Dialog engine: native <dialog> elements kept in a STACK.
// A dialog opened while another one is open sits ABOVE it; the parent stays in the DOM underneath, so closing
// the nested dialog simply shows the parent again. No Bootstrap Modal dependency. Styles: static/dialogs.css.
//
// Layouts (CSS): centered card on desktop, bottom sheet (drag handle, swipe down) up to 640px. The 'panel'
// variant (fiche) is a right side panel from 900px up: it is opened NON-modal there, so the map stays usable.
//
// DOM contract (used by the e2e helpers): <dialog class="vm-dialog" open> with .vm-dialog__title,
// .vm-dialog__body, .vm-dialog__footer. The topmost dialog carries [data-top], the ones under it [data-covered];
// a dialog that is animating out carries [data-closing] (it is already out of the stack).
// While a side panel is open, <html> carries [data-vm-panel] (the map overlay / toasts can make room for it).

const stack = [];
let uid = 0;

const PANEL_MQ = '(min-width: 900px)';
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const isSheet = dialog => getComputedStyle(dialog).getPropertyValue('--vm-dialog-sheet').trim() === '1';

function markTop() {
    stack.forEach((entry, i) => {
        const top = i === stack.length - 1;
        entry.dialog.toggleAttribute('data-top', top);
        entry.dialog.toggleAttribute('data-covered', !top);
        entry.dialog.toggleAttribute('data-nested', i > 0);
    });
    document.documentElement.toggleAttribute('data-vm-panel', stack.some(e => !e.modal));
}

// ------------------------------------------------------------------------- soft keyboard (phones)
// Bottom sheets are anchored to the layout viewport; when the on-screen keyboard opens only the VISUAL
// viewport shrinks (iOS, Android Chrome >= 108). --vm-kb = height hidden by the keyboard, read by dialogs.css.
let kbWatched = false;
function watchKeyboard() {
    if (kbWatched || !window.visualViewport) return;
    kbWatched = true;
    const vv = window.visualViewport;
    const update = () => {
        const hidden = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        const open = hidden > 60;
        document.documentElement.style.setProperty('--vm-kb', `${open ? hidden : 0}px`);
        document.documentElement.toggleAttribute('data-vm-kb', open);
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
}

/**
 * Closes a dialog: leaves the stack at once (so the promise settles and the next dialog can open right away),
 * then animates out and removes the element.
 */
function dismiss(entry, result, { instant = false } = {}) {
    if (entry.closed) return;
    entry.closed = true;

    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    const { dialog } = entry;
    dialog.removeAttribute('data-top');
    dialog.removeAttribute('data-covered');
    dialog.classList.remove('show');
    dialog.setAttribute('data-closing', '');
    markTop();
    entry.cleanup?.();
    entry.resolve(result);

    // Give the focus back (a modal dialog does it on close(); a non-modal panel does not).
    const restore = entry.opener;
    const focusInside = dialog.contains(document.activeElement);

    const finish = () => {
        if (dialog.open) dialog.close();
        dialog.remove();
        if (focusInside && restore?.isConnected && !stack.length) restore.focus?.({ preventScroll: true });
    };
    const animated = !instant && !reducedMotion() && getComputedStyle(dialog).animationName !== 'none';
    if (!animated) {
        finish();
        return;
    }
    let done = false;
    const once = () => { if (!done) { done = true; finish(); } };
    dialog.addEventListener('animationend', e => { if (e.target === dialog) once(); });
    setTimeout(once, 400);
}

/** Swipe down on the grab handle / header dismisses a bottom sheet. */
function enableSwipe(entry) {
    const { dialog } = entry;
    dialog.querySelectorAll('.vm-dialog__grab, .vm-dialog__head').forEach(zone => {
        zone.addEventListener('pointerdown', e => {
            if (e.button !== 0 || !isSheet(dialog) || entry.closed) return;
            if (e.target.closest('button, a, input, select, textarea, label')) return;
            const startY = e.clientY;
            const startT = performance.now();
            let dy = 0;
            zone.setPointerCapture(e.pointerId);
            dialog.style.transition = 'none';

            const move = ev => {
                const raw = ev.clientY - startY;
                dy = raw > 0 ? raw : -Math.sqrt(-raw) * 2; // rubber band upwards
                dialog.style.transform = `translateY(${dy}px)`;
            };
            const up = () => {
                zone.removeEventListener('pointermove', move);
                zone.removeEventListener('pointerup', up);
                zone.removeEventListener('pointercancel', up);
                const velocity = dy / Math.max(1, performance.now() - startT);
                dialog.style.transition = 'transform 200ms var(--vm-ease)';
                if (dy > 110 || (dy > 30 && velocity > 0.5)) {
                    dialog.style.transform = 'translateY(110%)';
                    setTimeout(() => entry.cancel({ instant: true }), 190);
                } else {
                    dialog.style.transform = '';
                    setTimeout(() => { dialog.style.transition = ''; }, 220);
                }
            };
            zone.addEventListener('pointermove', move);
            zone.addEventListener('pointerup', up);
            zone.addEventListener('pointercancel', up);
        });
    });
}

function makeButton({ label, cls, onClick, role, html }, entry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `vm-btn ${cls}`;
    if (html) btn.innerHTML = html;
    btn.append(label);
    if (role) btn.dataset.role = role;
    btn.onclick = () => onClick(entry, btn);
    return btn;
}

/**
 * Builds a dialog, pushes it on the stack and shows it. Returns the entry and a promise settled on close.
 * `cancelValue` is the value the promise resolves to when the dialog is dismissed without validating.
 * `head`: optional {media, meta, aside} elements placed around the title (fiche header).
 * `footer`: optional extra elements appended to the footer after the buttons.
 */
function openDialog({ titleHtml, element, buttons, width, height, variant, cancelValue, head = {}, footer = [] }) {
    watchKeyboard();
    const nested = stack.length > 0;
    // The side panel is non-modal on wide screens (map stays clickable); everything else is modal.
    const modal = !(variant === 'panel' && !nested && window.matchMedia(PANEL_MQ).matches);

    const dialog = document.createElement('dialog');
    dialog.className = 'vm-dialog' + (variant ? ` vm-dialog--${variant}` : '');
    if (!modal) dialog.classList.add('vm-dialog--docked');
    const key = `vm-dialog-${++uid}`;
    dialog.setAttribute('aria-labelledby', `${key}-title`);
    if (!modal) dialog.setAttribute('role', 'dialog');
    // Compat with window.vaderMapTest (map/testhook.js waits for '#modal0.show').
    if (!nested) { dialog.id = 'modal0'; dialog.classList.add('show'); }
    dialog.innerHTML = `
        <div class="vm-dialog__grab" aria-hidden="true"><span class="vm-dialog__handle"></span></div>
        <header class="vm-dialog__head">
            <div class="vm-dialog__heading"><h2 class="vm-dialog__title" id="${key}-title"></h2></div>
        </header>
        <div class="vm-dialog__body"></div>
        <footer class="vm-dialog__footer"></footer>`;
    const headEl = dialog.querySelector('.vm-dialog__head');
    const titleEl = dialog.querySelector('.vm-dialog__title');
    titleEl.innerHTML = titleHtml;
    if (!titleEl.textContent.trim()) headEl.classList.add('is-empty');
    if (head.media) headEl.prepend(head.media);
    if (head.meta) dialog.querySelector('.vm-dialog__heading').append(head.meta);
    if (head.aside) headEl.append(head.aside);
    const body = dialog.querySelector('.vm-dialog__body');
    body.replaceChildren(element);
    if (width && width !== -1) dialog.style.setProperty('--vm-dialog-width', width);
    if (height && height !== -1) dialog.style.setProperty('--vm-dialog-height', height);

    let resolve;
    const promise = new Promise(r => { resolve = r; });
    const entry = {
        dialog, resolve, modal, closed: false,
        opener: document.activeElement,
        cancel: opts => dismiss(entry, cancelValue, opts),
    };

    const footerEl = dialog.querySelector('.vm-dialog__footer');
    buttons.forEach(b => footerEl.append(makeButton(b, entry)));
    footer.forEach(el => footerEl.append(el));

    // Escape: handled here so the dialog animates out like any other dismissal.
    dialog.addEventListener('cancel', e => { e.preventDefault(); if (stack.at(-1) === entry) entry.cancel(); });
    // Safety net: the browser closed it by itself (e.g. a repeated Escape without user activation).
    dialog.addEventListener('close', () => dismiss(entry, cancelValue, { instant: true }));
    // Backdrop click (a click whose target is the dialog box itself) dismisses information dialogs only.
    if (variant !== 'confirm') {
        dialog.addEventListener('click', e => { if (e.target === dialog) entry.cancel(); });
    }
    if (!modal) {
        // A non-modal dialog gets no 'cancel' event: Escape closes it when nothing else is on top.
        const onKey = e => {
            if (e.key !== 'Escape' || e.defaultPrevented || stack.at(-1) !== entry) return;
            // Leave Escape to fields / menus outside the panel (e.g. the map search clears itself).
            const t = e.target;
            if (!dialog.contains(t) && t.closest?.('input, textarea, select, [contenteditable], [role=menu], [role=listbox]')) return;
            e.preventDefault();
            entry.cancel();
        };
        document.addEventListener('keydown', onKey);
        entry.cleanup = () => document.removeEventListener('keydown', onKey);
    }

    // Hairline under the header once the body is scrolled.
    body.addEventListener('scroll', () => dialog.toggleAttribute('data-scrolled', body.scrollTop > 2), { passive: true });
    // Keep the focused field visible above the on-screen keyboard.
    body.addEventListener('focusin', e => {
        if (!e.target.matches('input, textarea, select')) return;
        setTimeout(() => e.target.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }), 300);
    });

    stack.push(entry);
    document.body.append(dialog);
    markTop();
    if (modal) dialog.showModal();
    else dialog.show();
    enableSwipe(entry);

    // Focus: first form control of a confirmation, otherwise the dialog itself (no focus ring flash).
    const first = body.querySelector('input:not([type=hidden]):not([readonly]), select, textarea');
    if (first && variant === 'confirm') first.focus({ preventScroll: true });
    else { dialog.tabIndex = -1; dialog.focus({ preventScroll: true }); }

    return { entry, promise, nested };
}

/** Closes every open dialog at once (their promises settle with their cancel value). */
export function closeAllDialogs() {
    [...stack].reverse().forEach(e => e.cancel({ instant: true }));
}

/**
 * Shows an information dialog with a single close button ("Fermer"; "Retour" when nested).
 * Resolves when it is closed.
 * @param {string} titleHtml title (HTML)
 * @param {HTMLElement} element body content
 * @param {{width?: string, height?: string, depth?: number, variant?: string,
 *          head?: {media?: Element, meta?: Element, aside?: Element}, footer?: Element[]}} options
 *   CSS sizes (-1 = default); `depth` is ignored (derived from the stack); variant 'panel' = right side panel
 *   on wide screens, bottom sheet on phones; `head`/`footer`: extra elements around the title / after "Fermer".
 */
export function informationModal(titleHtml, element, { width = -1, height = -1, variant = '', head, footer } = {}) {
    const nested = stack.length > 0;
    const { promise } = openDialog({
        titleHtml, element, width, height, variant, head, footer, cancelValue: undefined,
        // A lone root "Fermer" is the primary action of the view; the fiche keeps it secondary (its primary is "Marquer").
        buttons: [{
            label: nested ? 'Retour' : 'Fermer',
            cls: `vm-dialog__close${!nested && variant !== 'panel' && !footer?.length ? ' vm-btn-primary' : ''}`,
            onClick: entry => entry.cancel(),
        }],
    });
    return promise;
}

/**
 * Shows a confirmation dialog. Resolves once it is closed:
 * - with { inputId: value } for the inputs listed in inputIds when "Valider" was clicked,
 * - with false otherwise (cancel, Escape, swipe, replaced).
 * With nestedDismiss (nested dialogs), validating also closes the whole stack underneath.
 * `validate(values)` (optional) may return false to keep the dialog open, e.g. after showing a fieldError().
 * `danger` paints "Valider" red (destructive action).
 * @param {string} titleHtml title (HTML)
 * @param {HTMLElement} element body content
 * @param {string[]} inputIds ids of the inputs to read on validation
 * @param {{width?: string, height?: string, depth?: number, nestedDismiss?: boolean, danger?: boolean,
 *          validate?: (values: object) => boolean|Promise<boolean>}} options
 * @returns {Promise<object|false>}
 */
export function confirmationModal(titleHtml, element, inputIds, {
    width = -1, height = -1, nestedDismiss = false, validate = null, danger = false,
} = {}) {
    const nested = stack.length > 0;
    const read = entry => {
        const values = {};
        inputIds.forEach(id => {
            values[id] = entry.dialog.querySelector(`#${CSS.escape(id)}`)?.value;
        });
        return values;
    };

    const onValidate = async (entry, btn) => {
        if (entry.busy || entry.closed) return;
        const values = read(entry);
        if (validate) {
            entry.busy = true;
            btn.disabled = true;
            let ok;
            try {
                ok = await validate(values);
            } finally {
                entry.busy = false;
                btn.disabled = false;
            }
            if (ok === false) return;
        }
        if (nestedDismiss && nested) {
            // Close everything underneath too (their promises settle with the cancel value).
            [...stack].filter(e => e !== entry).forEach(e => e.cancel({ instant: true }));
        }
        dismiss(entry, values);
    };

    const { entry, promise } = openDialog({
        titleHtml, element, width, height, variant: 'confirm', cancelValue: false,
        buttons: [
            { label: nested ? 'Retour' : 'Annuler', cls: 'vm-dialog__cancel', onClick: e => e.cancel() },
            { label: 'Valider', cls: danger ? 'vm-btn-danger' : 'vm-btn-primary', role: 'validate', onClick: onValidate },
        ],
    });

    // Enter in a single-line field validates (phones: the keyboard's "Go" key).
    entry.dialog.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.matches('input:not([type=hidden])')) {
            e.preventDefault();
            entry.dialog.querySelector('[data-role=validate]').click();
        }
    });
    return promise;
}

// ---------------------------------------------------------------------------------------------- toasts

let toastHost = null;

const TOAST_ICONS = {
    success: '<path d="M6.5 11.2 3.3 8l1.1-1.1 2.1 2.1 5.1-5.1 1.1 1.1z"/>',
    error: '<path d="M7 3h2v6H7zm0 8h2v2H7z"/>',
    info: '<path d="M7 3h2v2H7zM6 7h3v5h1v1H6v-1h1V8H6z"/>',
};

function getToastHost() {
    if (toastHost?.isConnected) return toastHost;
    toastHost = document.createElement('div');
    toastHost.className = 'vm-toasts';
    // A manual popover lives in the top layer, so toasts show above modal dialogs.
    if (HTMLElement.prototype.hasOwnProperty('popover')) toastHost.popover = 'manual';
    document.body.append(toastHost);
    return toastHost;
}

/**
 * Shows a compact toast (top on phones, bottom-right on desktop). Click to dismiss.
 * @param {string} message plain text
 * @param {{variant?: 'info'|'success'|'error', timeout?: number}} options
 */
export function toast(message, { variant = 'info', timeout = 3500 } = {}) {
    const host = getToastHost();
    const el = document.createElement('div');
    el.className = `vm-toast vm-toast--${variant}`;
    el.setAttribute('role', variant === 'error' ? 'alert' : 'status');
    el.innerHTML = `<svg class="vm-toast__icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">${TOAST_ICONS[variant] ?? TOAST_ICONS.info}</svg>`;
    const text = document.createElement('span');
    text.className = 'vm-toast__text';
    text.textContent = message;
    el.append(text);
    host.append(el);

    if (host.showPopover) {
        try {
            if (host.matches(':popover-open')) host.hidePopover();
            host.showPopover(); // re-shown last = above any dialog opened since
        } catch (err) { /* popover unsupported or detached: the fixed position still applies */ }
    }

    const remove = () => {
        if (el.classList.contains('vm-toast--out')) return;
        el.classList.add('vm-toast--out');
        setTimeout(() => {
            el.remove();
            if (!host.children.length && host.matches?.(':popover-open')) host.hidePopover();
        }, reducedMotion() ? 0 : 180);
    };
    const timer = setTimeout(remove, timeout);
    el.addEventListener('click', () => { clearTimeout(timer); remove(); });
    return el;
}

// ------------------------------------------------------------------------------------- inline validation

/** The element after which the error message goes: a [data-field] / .input-group wrapper, or the input. */
const errorAnchor = inputEl => inputEl.closest('[data-field], .input-group') ?? inputEl;

/** Removes the inline error of a field (if any). */
export function clearFieldError(inputEl) {
    inputEl.classList.remove('is-invalid');
    inputEl.removeAttribute('aria-invalid');
    inputEl.removeAttribute('aria-describedby');
    const anchor = errorAnchor(inputEl);
    anchor.classList.remove('is-invalid');
    if (anchor.nextElementSibling?.classList.contains('vm-field-error')) anchor.nextElementSibling.remove();
}

/** Shows an inline error under a field; it disappears as soon as the user edits the field. */
export function fieldError(inputEl, message) {
    clearFieldError(inputEl);
    const anchor = errorAnchor(inputEl);
    const err = document.createElement('div');
    err.className = 'vm-field-error';
    err.id = `vm-err-${++uid}`;
    err.setAttribute('role', 'alert');
    err.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M7 3h2v6H7zm0 8h2v2H7z"/></svg>';
    const text = document.createElement('span');
    text.textContent = message;
    err.append(text);
    anchor.after(err);
    anchor.classList.add('is-invalid');
    inputEl.classList.add('is-invalid');
    inputEl.setAttribute('aria-invalid', 'true');
    inputEl.setAttribute('aria-describedby', err.id);
    const clear = () => clearFieldError(inputEl);
    inputEl.addEventListener('input', clear, { once: true });
    anchor.querySelectorAll('select').forEach(s => s.addEventListener('change', clear, { once: true }));
    inputEl.focus();
}
