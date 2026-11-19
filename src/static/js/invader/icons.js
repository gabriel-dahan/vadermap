// Invader icon files: 4 states x claimed by the current user (white logo) or not.
// States: 0 bon état, 1 introuvable, 2 détruit, 3 abîmé (any other value is drawn like "bon état").

const IMG_PATH = '/img/';

const FILES = {
    0: ['invader-logo.png', 'invader-logo-white.png'],
    1: ['invader-logo-inexistent.png', 'invader-logo-white-inexistent.png'],
    2: ['invader-logo-broken.png', 'invader-logo-white-broken.png'],
    3: ['invader-logo-damaged.png', 'invader-logo-white-damaged.png'],
};

/** Every icon file name (8). */
export const ICON_FILES = Object.values(FILES).flat();

/** Geolocation pointer image. */
export const POINTER_URL = IMG_PATH + 'pointer.svg';

/** Icon file name for a state, claimed or not (also used as the map image id). */
export function iconFile(state, claimed) {
    const pair = FILES[state] ?? FILES[0];
    return pair[claimed ? 1 : 0];
}

/** Icon URL for a state, claimed or not. */
export function iconUrl(state, claimed) {
    return IMG_PATH + iconFile(state, claimed);
}

/** URL of an icon file name. */
export function iconFileUrl(file) {
    return IMG_PATH + file;
}
