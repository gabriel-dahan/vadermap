// Client for the VaderMap JSON API (served under /api/).

export class VaderAPI {
    constructor() {
        this.base = '/api/';
    }

    /** GET. Without payload, the endpoint is used as-is; with payload, it is sent as a query string. */
    async _get(endpoint, payload) {
        const url = payload === undefined
            ? endpoint
            : endpoint + '/?' + new URLSearchParams(payload).toString();
        return (await fetch(url, { method: 'GET' })).json();
    }

    async _post(endpoint, payload) {
        return (await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        })).json();
    }

    async getCurrentUser() {
        return await this._get(this.base + 'current-user');
    }

    async getMapData() {
        return await this._get(this.base + 'map');
    }

    async getInvaderImage(city, inv_id) {
        return await this._get(
            this.base + 'get-invader-image',
            {
                city: city,
                inv_id: inv_id
            }
        );
    }

    async getCities() {
        return await this._get(this.base + 'get-cities');
    }

    async changeState(lat, lng, state) {
        return await this._post(
            this.base + 'invader-change-state',
            {
                lat: lat,
                lng: lng,
                state: state
            }
        );
    }

    async claimInvader(lat, lng) {
        return await this._post(
            this.base + 'claim-invader',
            {
                lat: lat,
                lng: lng
            }
        );
    }

    /** Toggles the invader (db id) in the favourites of the current user -> {favorite: boolean}. */
    async toggleFavorite(id) {
        return await this._post(this.base + 'favorite-invader', { id: id });
    }

    async getUser(name) {
        return await this._get(
            this.base + 'get-user',
            {
                user: name
            }
        );
    }

    async addInvader(lat, lng, city, inv_id) {
        return await this._post(
            this.base + 'add-invader',
            {
                lat: lat,
                lng: lng,
                city: city,
                inv_id: inv_id
            }
        );
    }

    async updateInvader(lat, lng, city, inv_id) {
        return await this._post(
            this.base + 'update-invader',
            {
                lat: lat,
                lng: lng,
                city: city,
                inv_id: inv_id
            }
        );
    }

    async moveInvader(lat, lng, newLat, newLng) {
        return await this._post(
            this.base + 'move-invader',
            {
                lat: lat,
                lng: lng,
                new_lat: newLat,
                new_lng: newLng
            }
        );
    }

    async updateInvaderComment(lat, lng, comment) {
        return await this._post(
            this.base + 'update-invader-comment',
            {
                lat: lat,
                lng: lng,
                comment: comment
            }
        );
    }

    async deleteInvader(lat, lng) {
        return await this._post(
            this.base + 'delete-invader',
            {
                lat: lat,
                lng: lng
            }
        );
    }
}
