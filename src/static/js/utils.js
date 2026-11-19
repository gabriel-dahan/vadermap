// Shared helpers: HTML escaping, invader/state formatting, dates, platform and geocoding.

/** Escapes a value for safe insertion in HTML. null/undefined become ''. */
export function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Formats an invader as CITY_ID, or 'Non nommé' when it has no city/id. */
export function formatInvaderName(invader) {
    let invaderName = 'Non nommé';

    if (invader.city && invader.inv_id != null) {
        invaderName = `${invader.city}_${invader.inv_id}`;
    }

    return invaderName;
}

/** Coloured HTML label for a state (0 bon état, 1 introuvable, 2 détruit, 3 abîmé). */
export function formatStateHtml(state) {
    if (state == 1) {
        return '<span class="text-secondary-emphasis">introuvable</span>';
    } else if (state == 2) {
        return '<span class="text-danger-emphasis">détruit</span>';
    } else if (state == 0) {
        return '<span class="text-success-emphasis">bon état</span>';
    } else if (state == 3) {
        return '<span class="text-warning-emphasis">abîmé</span>';
    }
}

/** Plain-text label for a state. Any unknown id is reported as 'Abîmé', like before. */
export function stateLabel(state) {
    if (state == 0) return 'Bon état';
    if (state == 1) return 'Introuvable';
    if (state == 2) return 'Détruit';
    return 'Abîmé';
}

/** "Ajouté il y a ..." text for an ISO date-time, relative to now. */
export function formatDeltaTime(isoDateTime) {
    const date = new Date(isoDateTime);
    const now = new Date();

    const deltaTimeMilli = now.getTime() - date.getTime();
    const deltaTimeMin = Math.floor(deltaTimeMilli / (1000 * 60));
    const deltaTimeHours = Math.floor(deltaTimeMin / 60);
    const deltaTimeDays = Math.floor(deltaTimeHours / 24);
    const deltaTimeYears = Math.floor(deltaTimeDays / 365);

    if (deltaTimeYears > 0) {
        return `Ajouté il y a ${deltaTimeYears} an(s).`;
    } else if (deltaTimeDays > 0) {
        return `Ajouté il y a ${deltaTimeDays} jour(s).`;
    } else if (deltaTimeHours > 0) {
        return `Ajouté il y a ${deltaTimeHours} heure(s).`;
    } else if (deltaTimeMin > 0) {
        return `Ajouté il y a ${deltaTimeMin} minute(s).`;
    } else {
        return 'Ajouté il y a quelques secondes.';
    }
}

/** True when running on iOS (including iPad on iOS 13+, which reports itself as Mac). */
export function isIOS() {
    return [
        'iPad Simulator',
        'iPhone Simulator',
        'iPod Simulator',
        'iPad',
        'iPhone',
        'iPod'
    ].includes(navigator.platform)
    // iPad on iOS 13 detection
    || (navigator.userAgent.includes('Mac') && 'ontouchend' in document);
}

/** Highest valid invader number for a city. For LIL the highest number is one less. */
export function maxInvaderId(cities, city) {
    const maxId = cities[city].invaders;
    return city == 'LIL' ? maxId - 1 : maxId;
}

/**
 * Whether city + raw id form a valid invader name.
 * rawId comes from an input, so it may be a string: Number('') is 0 (only LIL accepts 0).
 * A null rawId is invalid.
 */
export function isValidInvaderName(cities, rawCity, rawInvId) {
    const inv_id = rawInvId != null ? Number(rawInvId) : null;
    const city = inv_id != null ? rawCity : null;

    const maxId = maxInvaderId(cities, rawCity);
    return (1 <= inv_id && inv_id <= maxId) || (city == 'LIL' && 0 <= inv_id && inv_id <= maxId);
}

/** Reverse geocoding through Nominatim. Returns the JSON, or undefined on network error. */
export async function getNominatimInfos(lat, lng) {
    const nominatimUrl = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' + lat + '&lon=' + lng;

    try {
        return (await fetch(nominatimUrl)).json();
    } catch (err) {
        console.error(err);
    }
}
