// Invader dialogs (fiche, rename, add, status, comment, delete). Engine-agnostic; styles in static/dialogs.css.
// Nested dialogs stay open ABOVE the fiche (see ui/modals.js), so they use distinct input ids:
//   status (hidden input driven by the state cards) -> #invader-status-select (the fiche keeps #invader-status)
//   comment textarea -> #invader-comment-input (the fiche keeps #invader-comment for the comment section)
// Every piece of user data goes through escapeHtml() or textContent.
import {
    escapeHtml, formatInvaderName, stateLabel,
    formatDeltaTime, isValidInvaderName, maxInvaderId,
} from '../utils.js';
import { informationModal, confirmationModal, closeAllDialogs, toast, fieldError } from '../ui/modals.js';

// 16px pixel-style icons (currentColor)
const svg = (path, size = 16) =>
    `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${path}</svg>`;
const ICON = {
    copy: svg('<path d="M5 1h9v1h1v9h-1v1H5v-1H4V2h1zm1 2v7h7V3zM2 5h1v8h8v1h1v1H2v-1H1V6h1z"/>'),
    check: svg('<path d="M6.5 11.2 3.3 8l1.1-1.1 2.1 2.1 5.1-5.1 1.1 1.1z"/>'),
    heart: svg('<path d="M3 2h3v1h1v1h2V3h1V2h3v1h1v1h1v4h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H7v-1H6v-1H5v-1H4v-1H3V9H2V8H1V4h1V3h1zm0 2v3h1v1h1v1h1v1h1v1h2v-1h1V9h1V8h1V7h1V4h-1V3h-2v1h-1v1H7V4H6V3H4v1z"/>'),
    heartOn: svg('<path d="M3 2h3v1h1v1h2V3h1V2h3v1h1v1h1v4h-1v1h-1v1h-1v1h-1v1h-1v1H9v1H7v-1H6v-1H5v-1H4v-1H3V9H2V8H1V4h1V3h1z"/>'),
    pen: svg('<path d="M11 2h2v1h1v2h-1v1h-1V5h-1V4h-1V3h1zM9 4h1v1h1v1h1v1h-1v1h-1v1H9v1H8v1H7v1H6v1H3v-3h1V9h1V8h1V7h1V6h1V5h1z"/>', 14),
    plus: svg('<path d="M7 2h2v5h5v2H9v5H7V9H2V7h5z"/>', 14),
    trash: svg('<path d="M6 1h4v1h4v2H2V2h4zM3 5h10v9h-1v1H4v-1H3zm2 2v6h2V7zm4 0v6h2V7z"/>'),
    calendar: svg('<path d="M4 1h2v1h4V1h2v1h2v13H2V2h2zM3 6v8h10V6zm1 2h2v2H4zm3 0h2v2H7zm3 0h2v2h-2zm-6 3h2v2H4zm3 0h2v2H7z"/>'),
    clock: svg('<path d="M6 1h4v1h2v1h1v1h1v2h1v4h-1v2h-1v1h-1v1h-2v1H6v-1H4v-1H3v-1H2v-2H1V6h1V4h1V3h1V2h2zm0 2v1H5v1H4v1H3v4h1v1h1v1h1v1h4v-1h1v-1h1v-1h1V7h-1V5h-1V4h-1V3zm1 1h2v4h3v2H7z"/>'),
    pin: svg('<path d="M6 1h4v1h1v1h1v1h1v5h-1v1h-1v2h-1v1H9v2H7v-2H6v-1H5v-2H4V9H3V4h1V3h1V2h1zm1 3v1H6v2h1v1h2V7h1V5H9V4z"/>'),
    warn: svg('<path d="M7 1h2v2h1v3h1v3h1v3h1v2h1v1H1v-1h1v-2h1V9h1V6h1V3h1V1zm0 5v4h2V6zm0 5v2h2v-2z"/>', 22),
    move: svg('<path d="M7 0h2v1h1v1h1v1H9v4h4V5h1v1h1v1h1v2h-1v1h-1v1h-1V9H9v4h2v1h-1v1H9v1H7v-1H6v-1H5v-1h2V9H3v2H2v-1H1V9H0V7h1V6h1V5h1v2h4V3H5V2h1V1h1z"/>', 22),
};

const STATE_TONE = { 0: 'ok', 1: 'missing', 2: 'destroyed', 3: 'damaged' };
const toneOf = state => STATE_TONE[state] ?? 'damaged';
/** The lowercase state text of the fiche (#invader-status), capitalised by CSS. */
const stateText = state => stateLabel(state).toLowerCase();

/** Invader name wrapped for the titles: the ID in the mono face. */
const idHtml = invader => `<span class="vm-id">${escapeHtml(formatInvaderName(invader))}</span>`;

const cityOptions = (cities, selectedCity) =>
    Object.keys(cities).map(code =>
        `<option value="${escapeHtml(code)}"${code === selectedCity ? ' selected' : ''}>${escapeHtml(code)}</option>`
    ).join('');

const usersHtml = users => users.length === 0
    ? '<li class="vm-users__empty">Aucun utilisateur</li>'
    : users.map(user => {
        const name = String(user.name ?? '');
        return `<li><a class="vm-user vm-focusable" href="/user/${encodeURIComponent(name)}"
            data-initial="${escapeHtml(name.charAt(0).toUpperCase())}">${escapeHtml(name)}</a></li>`;
    }).join('');

/** Copies the text of an input; resolves to true on success. */
async function copyText(inputEl) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(inputEl.value);
            return true;
        }
    } catch (err) {
        console.error(err);
    }
    try {
        inputEl.focus();
        inputEl.select();
        return document.execCommand('copy');
    } catch (err) {
        console.error(err);
        return false;
    }
}

/**
 * City select + id input ("PA _ 123") with a live hint of the valid range for the selected city.
 * Returns the wrapper element (the select is #invader-city, the input #invader-id).
 */
function idField(cities, selected, value, hintText) {
    const el = document.createElement('div');
    el.className = 'vm-form';
    el.innerHTML = `
        <div class="vm-idfield" data-field>
            <label class="vm-idfield__city">
                <span class="vm-sr-only">Ville</span>
                <select id="invader-city">${cityOptions(cities, selected)}</select>
                <svg class="vm-idfield__chevron" viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M3 5h10v2h-1v1h-1v1h-1v1H9v1H7v-1H6V9H5V8H4V7H3z"/></svg>
            </label>
            <span class="vm-idfield__sep" aria-hidden="true">_</span>
            <label class="vm-idfield__num">
                <span class="vm-sr-only">Identifiant</span>
                <input id="invader-id" type="number" inputmode="numeric" min="0" placeholder="123" autocomplete="off">
            </label>
        </div>
        <p class="vm-hint"><span class="vm-hint__range"></span> ${escapeHtml(hintText)}</p>`;
    const select = el.querySelector('#invader-city');
    const range = el.querySelector('.vm-hint__range');
    const input = el.querySelector('#invader-id');
    if (value != null) input.value = value;
    const updateRange = () => {
        const city = cities[select.value];
        if (!city) { range.textContent = ''; return; }
        const min = select.value === 'LIL' ? 0 : 1;
        range.textContent = `${city.name} : n° ${min} à ${maxInvaderId(cities, select.value)}.`;
    };
    select.addEventListener('change', updateRange);
    updateRange();
    // A tap anywhere on the city part opens the select (the label wraps it).
    return el;
}

// ------------------------------------------------------------------------------------- nested dialogs

/** Nested dialog: change state (4 selectable cards). Resolves to {'invader-status-select': value} or false. */
async function statusDialog(ctx, invader, hasInvader) {
    const content = document.createElement('div');
    content.innerHTML = `
        <p class="vm-lead">Dans quel état est l'invader aujourd'hui ?</p>
        <input type="hidden" id="invader-status-select">
        <div class="vm-state-grid" role="radiogroup" aria-label="État de l'invader">
            ${[0, 1, 2, 3].map(i => `
                <button type="button" class="vm-state-card vm-tone-${toneOf(i)}" role="radio" data-value="${i}" aria-checked="false" tabindex="-1">
                    <img src="${escapeHtml(ctx.iconUrl(i, hasInvader))}" alt="" width="36" height="36">
                    <span>${escapeHtml(stateLabel(i))}</span>
                </button>`).join('')}
        </div>`;
    // DOM order: Bon état, Introuvable, Détruit, Abîmé. CSS shows them by severity (Bon état, Abîmé, Détruit,
    // Introuvable); the arrow keys follow that visual order.

    const input = content.querySelector('#invader-status-select');
    const VISUAL = ['0', '3', '2', '1'];
    const cards = [...content.querySelectorAll('.vm-state-card')]
        .sort((a, b) => VISUAL.indexOf(a.dataset.value) - VISUAL.indexOf(b.dataset.value));
    const select = value => {
        input.value = String(value);
        cards.forEach(c => {
            const on = c.dataset.value === String(value);
            c.setAttribute('aria-checked', on);
            c.tabIndex = on ? 0 : -1;
        });
    };
    cards.forEach((card, i) => {
        card.onclick = () => select(card.dataset.value);
        card.onkeydown = e => {
            const next = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
            if (!next) return;
            e.preventDefault();
            const target = cards[(i + next + cards.length) % cards.length];
            select(target.dataset.value);
            target.focus();
        };
    });
    select(invader.state);

    const res = await confirmationModal(`Modifier le statut de ${idHtml(invader)}`,
        content, ['invader-status-select'], { width: '440px' });
    if (res) {
        await ctx.api.changeState(invader.lat, invader.lng, Number(res['invader-status-select']));
        await ctx.refresh();
    }
    return res;
}

/** Nested dialog: comment. Resolves to {'invader-comment-input': value} or false. */
async function commentDialog(ctx, invader) {
    const content = document.createElement('div');
    content.className = 'vm-form';
    content.innerHTML = `
        <p class="vm-lead">Indiquez où le trouver si son emplacement n'est pas évident.</p>
        <label for="invader-comment-input" class="vm-label">Commentaire sur ${idHtml(invader)}</label>
        <textarea class="vm-textarea" id="invader-comment-input" rows="5" placeholder="Ex. : au-dessus de la porte, côté cour…"></textarea>`;
    content.querySelector('#invader-comment-input').value = invader.comment ?? '';
    const title = invader.comment ? 'Modifier le commentaire' : 'Ajouter un commentaire';
    const res = await confirmationModal(title, content, ['invader-comment-input'], { width: '480px' });
    if (res) {
        await ctx.api.updateInvaderComment(invader.lat, invader.lng, res['invader-comment-input']);
        await ctx.refresh();
    }
    return res;
}

/** Nested dialog: delete (validating closes every dialog). */
async function deleteDialog(ctx, invader) {
    const content = document.createElement('div');
    content.className = 'vm-notice vm-tone-destroyed';
    content.innerHTML = `<span class="vm-notice__icon">${ICON.trash}</span>
        <p>Confirmez-vous la suppression de l'invader ${idHtml(invader)} ? Cette action est irréversible.</p>`;
    const ok = await confirmationModal('Suppression', content, [],
        { nestedDismiss: true, danger: true, width: '420px' });
    if (ok) {
        await ctx.api.deleteInvader(invader.lat, invader.lng);
        await ctx.refresh();
    }
    return ok;
}

/** Nested dialog: the photo, large. */
function photoDialog(invader, src) {
    const content = document.createElement('figure');
    content.className = 'vm-photo';
    const img = document.createElement('img');
    img.src = src;
    img.alt = `Photo de ${formatInvaderName(invader)}`;
    content.append(img);
    informationModal(`Photo de ${idHtml(invader)}`, content, { width: '560px' });
}

// -------------------------------------------------------------------------------------------- fiche

/**
 * Opens the "Fiche d'identité": right side panel on wide screens (map stays usable), bottom sheet on phones.
 * @param {object} ctx map controller context
 * @param {object} invader invader from /api/map
 */
export async function openInvaderSheet(ctx, invader) {
    closeAllDialogs(); // a single fiche at a time (the docked panel lets the user open another one)
    const user = ctx.currentUser;
    let hasInvader = ctx.hasInvader(invader);
    const isOwner = invader.users.length > 0 ? user.id === invader.users[0].id : true;
    const canDelete = isOwner || user.privileges >= 1;
    const date = new Date(invader.date);
    const name = formatInvaderName(invader);

    // ---- header: photo, title (eyebrow + ID), badges, favourite
    const media = document.createElement('button');
    media.type = 'button';
    media.className = 'vm-fiche__thumb vm-focusable';
    media.setAttribute('aria-label', 'Agrandir la photo');
    media.disabled = true;
    media.innerHTML = `<img id="invader-image-modal" alt="Photo de ${escapeHtml(name)}" decoding="async">`;

    const meta = document.createElement('div');
    meta.className = 'vm-fiche__badges';
    meta.innerHTML = `
        <span class="vm-badge vm-tone-${toneOf(invader.state)}" id="invader-badge"><span id="invader-status">${escapeHtml(stateText(invader.state))}</span></span>
        <span class="vm-badge no-dot" id="invader-claim-badge"></span>`;

    const aside = document.createElement('div');
    aside.className = 'vm-fiche__fav';
    aside.innerHTML = `
        <button id="mark-invader-as-favorite" type="button" class="vm-btn vm-btn-icon vm-btn-ghost" aria-pressed="false"
            title="Ajouter aux favoris"><span class="vm-sr-only">Ajouter aux favoris</span></button>`;
    const favBtn = aside.querySelector('button');
    const renderFavorite = () => {
        const on = ctx.isFavorite(invader);
        favBtn.setAttribute('aria-pressed', String(on));
        favBtn.title = on ? 'Retirer des favoris' : 'Ajouter aux favoris';
        favBtn.innerHTML = `${on ? ICON.heartOn : ICON.heart}<span class="vm-sr-only">${favBtn.title}</span>`;
    };
    renderFavorite();
    favBtn.onclick = async () => {
        await ctx.toggleFavorite(invader);
        renderFavorite();
    };

    // ---- footer: the primary action, thumb-reachable on phones
    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.id = 'claim-invader';

    // ---- body
    const content = document.createElement('div');
    content.className = 'vm-fiche';
    content.innerHTML = `
        <section class="vm-sec" aria-labelledby="vm-sec-state">
            <h3 class="vm-sec__title" id="vm-sec-state">État</h3>
            <div class="vm-group">
                <div class="vm-row vm-fiche__state">
                    <img id="invader-status-img" class="vm-row__icon" alt="" width="32" height="32">
                    <div class="vm-row__text">
                        <span class="vm-row__label" id="invader-state-label"></span>
                        <span class="vm-row__sub">Signalez-le s'il a changé.</span>
                    </div>
                    <button id="change-status" type="button" class="vm-btn vm-btn-sm vm-btn-soft">Changer l'état</button>
                </div>
            </div>
        </section>

        <section id="invader-comment" class="vm-sec" aria-labelledby="vm-sec-comment"></section>

        <section class="vm-sec" aria-labelledby="vm-sec-info">
            <h3 class="vm-sec__title" id="vm-sec-info">Infos</h3>
            <ul class="vm-group vm-info" id="invader-info">
                <li class="vm-row">${ICON.calendar}<span>${escapeHtml(date.toLocaleString())}</span></li>
                <li class="vm-row">${ICON.clock}<span>${escapeHtml(formatDeltaTime(date.toISOString()))}</span></li>
                <li class="vm-row vm-info__coords">${ICON.pin}
                    <input name="invader-coordinates" class="vm-coords" readonly aria-label="Coordonnées" spellcheck="false">
                    <button id="copy-coordinates" type="button" class="vm-btn vm-btn-icon vm-btn-ghost" aria-label="Copier les coordonnées" title="Copier les coordonnées">${ICON.copy}</button>
                </li>
            </ul>
        </section>

        <section class="vm-sec" aria-labelledby="vm-sec-users">
            <h3 class="vm-sec__title" id="vm-sec-users">Utilisateurs <span class="vm-count" id="invader-owners-count"></span></h3>
            <ul class="vm-users" id="invader-owners"></ul>
        </section>

        ${canDelete ? `
        <section class="vm-sec vm-danger" aria-label="Zone de danger">
            <button id="delete-invader" type="button" class="vm-btn vm-btn-danger-soft">${ICON.trash}Supprimer</button>
            <p class="vm-hint">Retire l'invader de la carte pour tout le monde.</p>
        </section>` : ''}
    `;

    const coordsEl = content.querySelector('[name="invader-coordinates"]');
    coordsEl.value = `${invader.lat},${invader.lng}`;
    coordsEl.addEventListener('focus', () => coordsEl.select());

    const statusEl = meta.querySelector('#invader-status');
    const badgeEl = meta.querySelector('#invader-badge');
    const claimBadge = meta.querySelector('#invader-claim-badge');
    const statusImg = content.querySelector('#invader-status-img');
    const stateLabelEl = content.querySelector('#invader-state-label');
    const stateRow = content.querySelector('.vm-fiche__state');
    const owners = content.querySelector('#invader-owners');
    const ownersCount = content.querySelector('#invader-owners-count');

    const renderState = () => {
        const tone = `vm-tone-${toneOf(invader.state)}`;
        statusEl.textContent = stateText(invader.state);
        badgeEl.className = `vm-badge ${tone}`;
        stateRow.className = `vm-row vm-fiche__state ${tone}`;
        stateLabelEl.textContent = stateLabel(invader.state);
        statusImg.setAttribute('src', ctx.iconUrl(invader.state, hasInvader));
    };
    const renderClaim = () => {
        claimBtn.className = `vm-btn vm-fiche__claim ${hasInvader ? 'vm-btn-soft' : 'vm-btn-primary'}`;
        claimBtn.innerHTML = hasInvader ? ICON.check : '<span class="vm-invader-glyph" aria-hidden="true"></span>';
        claimBtn.append(hasInvader ? 'Ne plus marquer' : 'Marquer');
        claimBadge.className = `vm-badge no-dot ${hasInvader ? 'vm-tone-accent' : 'vm-tone-primary'}`;
        claimBadge.textContent = hasInvader ? 'Marqué' : 'Non marqué';
    };
    const renderUsers = () => {
        owners.innerHTML = usersHtml(invader.users);
        ownersCount.textContent = invader.users.length ? String(invader.users.length) : '';
    };
    renderState();
    renderClaim();
    renderUsers();

    // Comment section (user text set via textContent only)
    const commentSection = content.querySelector('#invader-comment');
    const renderComment = () => {
        if (invader.comment) {
            commentSection.innerHTML = `
                <h3 class="vm-sec__title" id="vm-sec-comment"><span>Commentaire</span>
                    <button id="add-invader-comment" type="button" class="vm-link">${ICON.pen}modifier</button></h3>
                <p class="vm-comment"></p>`;
            commentSection.querySelector('.vm-comment').textContent = invader.comment;
        } else {
            commentSection.innerHTML = `
                <h3 class="vm-sec__title" id="vm-sec-comment">Commentaire</h3>
                <button id="add-invader-comment" type="button" class="vm-add">${ICON.plus}Ajouter un commentaire</button>`;
        }
        commentSection.querySelector('#add-invader-comment').onclick = async () => {
            const res = await commentDialog(ctx, invader);
            if (res) {
                invader.comment = res['invader-comment-input'];
                renderComment();
            }
        };
    };
    renderComment();

    claimBtn.onclick = async () => {
        hasInvader = !hasInvader;
        if (hasInvader) {
            invader.users.push(user);
        } else {
            invader.users = invader.users.filter(u => u.name !== user.name);
        }
        renderClaim();
        renderUsers();
        statusImg.setAttribute('src', ctx.iconUrl(invader.state, hasInvader));

        await ctx.api.claimInvader(invader.lat, invader.lng);
        await ctx.refresh();
    };

    content.querySelector('#change-status').onclick = async () => {
        const res = await statusDialog(ctx, invader, hasInvader);
        if (res) {
            invader.state = Number(res['invader-status-select']);
            renderState();
        }
    };

    if (canDelete) {
        content.querySelector('#delete-invader').onclick = () => { deleteDialog(ctx, invader); };
    }

    const copyBtn = content.querySelector('#copy-coordinates');
    let copyTimer;
    copyBtn.onclick = async () => {
        if (await copyText(coordsEl)) {
            toast('Coordonnées copiées', { variant: 'success' });
            copyBtn.innerHTML = ICON.check; // brief confirmation on the button itself
            copyBtn.classList.add('is-done');
            clearTimeout(copyTimer);
            copyTimer = setTimeout(() => { copyBtn.innerHTML = ICON.copy; copyBtn.classList.remove('is-done'); }, 1600);
        } else {
            toast('Impossible de copier les coordonnées', { variant: 'error' });
        }
    };

    informationModal(
        `<span class="vm-dialog__eyebrow">Fiche d'identité de</span> <strong class="vm-fiche__id${invader.city && invader.inv_id != null ? '' : ' is-unnamed'}">${escapeHtml(name)}</strong>`,
        content, { variant: 'panel', head: { media, meta, aside }, footer: [claimBtn] });

    const img = media.querySelector('#invader-image-modal');
    let src = null;
    if (invader.city && invader.inv_id != null) {
        try {
            src = (await ctx.api.getInvaderImage(invader.city, invader.inv_id)).img;
        } catch (err) {
            console.error(err);
        }
    }
    img.addEventListener('load', () => media.classList.add('has-image'), { once: true });
    img.src = src || ctx.iconUrl(1, false);
    if (src) {
        media.disabled = false;
        media.onclick = () => photoDialog(invader, src);
    } else {
        media.classList.add('is-placeholder');
    }
}

// ------------------------------------------------------------------------------------- rename / add

/**
 * Rename dialog (change CITY_ID of an invader).
 * @param {object} ctx map controller context
 * @param {object} invader
 */
export async function openRenameDialog(ctx, invader) {
    closeAllDialogs();
    const selected = ctx.cities[invader.city] ? invader.city : 'PA';
    const content = idField(ctx.cities, selected, invader.inv_id ? invader.inv_id : 0,
        "Spécifier un identifiant permet d'ajouter automatiquement une image.");

    const res = await confirmationModal(`Modifier l'invader ${idHtml(invader)} ?`,
        content, ['invader-city', 'invader-id'], {
            width: '420px',
            validate: v => {
                if (isValidInvaderName(ctx.cities, v['invader-city'], v['invader-id'])) return true;
                fieldError(content.querySelector('#invader-id'),
                    `Cet identifiant est supérieur à l'identifiant maximal pour cette région (${maxInvaderId(ctx.cities, v['invader-city'])} à ${ctx.cities[v['invader-city']].name}) ou inférieur à 1 (ou 0 pour Lille).`);
                return false;
            },
        });
    if (!res) return;

    const rawId = res['invader-id'];
    const rawCity = res['invader-city'];

    const id = Number(rawId);
    const existing = ctx.getInvaderById(rawCity, id);
    if (!existing) {
        await ctx.api.updateInvader(invader.lat, invader.lng, rawCity, id);
        await ctx.refresh();
    } else {
        const info = document.createElement('div');
        info.className = 'vm-notice vm-tone-damaged';
        info.innerHTML = `<span class="vm-notice__icon">${ICON.warn}</span><p></p>`;
        info.querySelector('p').textContent = `L'invader ${existing.city}_${existing.inv_id} existe déjà.`;
        informationModal('Identifiant déjà utilisé', info, { width: '420px' });
    }
}

/**
 * Add dialog (new invader at lat/lng; offers to move an existing one).
 * @param {object} ctx map controller context
 * @param {number} lat
 * @param {number} lng
 */
export async function openAddDialog(ctx, lat, lng) {
    closeAllDialogs();
    const content = document.createElement('div');
    content.innerHTML = `
        <p class="vm-lead">Si possible, donnez son identifiant (voir application flashInvaders&copy;) :</p>
        <p class="vm-where">${ICON.pin}<span class="vm-mono">${escapeHtml(lat.toFixed(5))}, ${escapeHtml(lng.toFixed(5))}</span></p>`;
    content.append(idField(ctx.cities, 'PA', null, "Cela permet d'ajouter automatiquement une image."));

    const res = await confirmationModal(
        `Ajouter l'invader <span class="vm-num">n°${ctx.invaderCount() + 1}</span> ?`,
        content, ['invader-city', 'invader-id'], {
            width: '420px',
            validate: v => {
                if (isValidInvaderName(ctx.cities, v['invader-city'], v['invader-id'])) return true;
                fieldError(content.querySelector('#invader-id'),
                    `Cet identifiant est supérieur à l'identifiant maximal pour cette région (${ctx.cities[v['invader-city']].invaders} à ${ctx.cities[v['invader-city']].name}) ou inférieur à 1.`);
                return false;
            },
        });
    if (!res) return;

    const rawId = res['invader-id'];
    const rawCity = res['invader-city'];

    const id = Number(rawId);
    const existing = ctx.getInvaderById(rawCity, id);
    if (!existing) {
        await ctx.api.addInvader(lat, lng, rawCity, id);
        await ctx.refresh();
        return;
    }

    const name = `${existing.city}_${existing.inv_id}`;
    const info = document.createElement('div');
    info.className = 'vm-notice vm-tone-primary';
    info.innerHTML = `<span class="vm-notice__icon">${ICON.move}</span>
        <p>L'invader ${escapeHtml(name)} existe déjà, voulez-vous le déplacer ?</p>`;
    const ok = await confirmationModal(`Déplacer l'invader <span class="vm-id">${escapeHtml(name)}</span> ?`, info, [],
        { width: '420px' });
    if (ok) {
        await ctx.api.moveInvader(existing.lat, existing.lng, lat, lng);
        await ctx.refresh();
    }
}
