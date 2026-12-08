// Keeps the map state in the address bar so that a link opens the same view:
//
//   #z=3.5&x=48.44&y=29.87&l=numenroch
//
// z = zoom, x/y = centre in percent of the map (same units as "coords" in
// data/*.json), l = the open location (taken from its alias, e.g. "Numenroch").
// Only the part after # is used, so the page is never reloaded and the back
// button is not filled with map movements (history.replaceState).

import MapService from './map-service.js';
import DetailPanelService from './detail-panel-service.js';

const WRITE_DELAY_MS = 400;
const LOCATION_ZOOM = 4;
const COPIED_LABEL_MS = 1500;

class UrlStateService {
    constructor() {
        this.slugToLocation = new Map();
        this.locationToSlug = new Map();
        this.writeTimer = null;
        this.lastWritten = null;
    }

    // true if the address contains a map state (a shared link)
    hasState() {
        const params = new URLSearchParams(window.location.hash.slice(1));
        return ['z', 'x', 'y', 'l'].some(key => params.has(key));
    }

    initialize(locations) {
        this.buildSlugs(locations);
        this.applyHash();

        MapService.map.on('moveend', () => this.scheduleWrite());
        DetailPanelService.onChange(() => this.scheduleWrite());
        window.addEventListener('hashchange', () => {
            if (window.location.hash !== this.lastWritten) this.applyHash();
        });
        document.addEventListener('click', (event) => {
            const button = event.target.closest('.detail-panel-share');
            if (button) this.copyLink(button);
        });
    }

    // "Machair · Город Ночи" -> "machair". Names that collide get -2, -3, ...
    buildSlugs(locations) {
        locations.forEach(location => {
            const source = (location.alias || location.name).split('·')[0];
            const base = source.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
                || `location-${location.id}`;
            let slug = base;
            for (let n = 2; this.slugToLocation.has(slug); n++) slug = `${base}-${n}`;
            this.slugToLocation.set(slug, location);
            this.locationToSlug.set(location, slug);
        });
    }

    parseHash() {
        const params = new URLSearchParams(window.location.hash.slice(1));
        const number = (key) => {
            const value = params.get(key);
            return value !== null && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
        };
        return { z: number('z'), x: number('x'), y: number('y'), l: params.get('l') };
    }

    applyHash() {
        const state = this.parseHash();
        const location = state.l ? this.slugToLocation.get(state.l) : null;
        const { minZoom, maxZoom } = MapService.config;
        const map = MapService.map;

        if (state.x !== null && state.y !== null) {
            const zoom = Math.min(maxZoom, Math.max(minZoom, state.z ?? MapService.getInitialZoom()));
            const x = Math.min(100, Math.max(0, state.x));
            const y = Math.min(100, Math.max(0, state.y));
            map.setView(MapService.percentToLatLng([x, y]), zoom, { animate: false });
        } else if (location) {
            map.setView(location.latLng, Math.min(maxZoom, LOCATION_ZOOM), { animate: false });
        }

        if (location) {
            DetailPanelService.showLocation(location);
        } else if (DetailPanelService.isOpenPanel()) {
            DetailPanelService.close();
        }
    }

    scheduleWrite() {
        clearTimeout(this.writeTimer);
        this.writeTimer = setTimeout(() => this.write(), WRITE_DELAY_MS);
    }

    write() {
        clearTimeout(this.writeTimer);
        const map = MapService.map;
        const pixel = map.project(map.getCenter(), map.getMaxZoom());
        const x = pixel.x / MapService.mapWidth * 100;
        const y = pixel.y / MapService.mapHeight * 100;
        const zoom = map.getZoom();
        const current = DetailPanelService.currentLocation;

        // A fresh visitor on the default view keeps a clean address
        const isDefaultView = zoom === MapService.getInitialZoom()
            && Math.abs(x - 50) < 0.01 && Math.abs(y - 50) < 0.01;

        let hash = '';
        if (current || !isDefaultView) {
            const params = new URLSearchParams();
            params.set('z', String(Math.round(zoom * 10) / 10));
            params.set('x', x.toFixed(2));
            params.set('y', y.toFixed(2));
            if (current && this.locationToSlug.has(current)) params.set('l', this.locationToSlug.get(current));
            hash = `#${params.toString()}`;
        }

        if (hash !== window.location.hash) {
            this.lastWritten = hash;
            history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
        }
    }

    async copyLink(button) {
        this.write();  // the address must be up to date, not 400 ms behind
        const url = window.location.href;

        let copied = false;
        try {
            await navigator.clipboard.writeText(url);
            copied = true;
        } catch (error) {
            // Not a secure context or permission denied: fall back to the old way
            const field = document.createElement('textarea');
            field.value = url;
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
            field.remove();
        }

        const original = button.textContent;
        button.textContent = copied ? '✓' : '✕';
        button.title = copied ? 'Ссылка скопирована' : 'Не удалось скопировать, скопируйте адрес из строки браузера';
        setTimeout(() => {
            button.textContent = original;
            button.title = 'Скопировать ссылку на локацию';
        }, COPIED_LABEL_MS);
    }
}

export default new UrlStateService();
