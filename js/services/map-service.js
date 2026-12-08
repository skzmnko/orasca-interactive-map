import { MAP_WIDTH_MILES } from '../core/constants.js';

const TILES_PATH = 'images/tiles';

// Used when images/tiles/tiles.json is missing (the original 10000 px map).
// tools/slice_tiles.py writes that file for new maps.
const DEFAULT_TILE_CONFIG = {
    width: 10000,
    height: 10000,
    tileSize: 512,
    minZoom: 0,
    maxZoom: 5,
    format: 'webp'
};

class MapService {
    constructor() {
        this.map = null;
        this.bounds = null;
        this.config = { ...DEFAULT_TILE_CONFIG };
        this.mapWidth = this.config.width;
        this.mapHeight = this.config.height;
        this.scaleControl = null;
    }

    async loadConfig() {
        let loaded = {};
        try {
            const response = await fetch(`${TILES_PATH}/tiles.json`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            loaded = await response.json();
        } catch (error) {
            console.warn('ℹ️ tiles.json not found, using default map size:', error.message);
        }

        const config = { ...DEFAULT_TILE_CONFIG };
        ['width', 'height', 'tileSize', 'minZoom', 'maxZoom'].forEach(key => {
            if (Number.isFinite(loaded[key]) && loaded[key] >= 0) config[key] = loaded[key];
        });
        if (typeof loaded.format === 'string') config.format = loaded.format;
        // Changes whenever the tiles change (tools/slice_tiles.py), see addTileLayer()
        if (typeof loaded.version === 'string' && /^[\w.-]+$/.test(loaded.version)) config.version = loaded.version;

        this.config = config;
        this.mapWidth = config.width;
        this.mapHeight = config.height;
        console.log(`🗺️ Map ${config.width}x${config.height}px, zoom ${config.minZoom}-${config.maxZoom}`);
        return config;
    }

    initialize(mapElementId) {
        this.map = L.map(mapElementId, {
            minZoom: this.config.minZoom,
            maxZoom: this.config.maxZoom,
            zoomSnap: 0.5,
            attributionControl: false,
            preferCanvas: true,
            crs: L.CRS.Simple,
            zoomControl: false,
            maxBoundsViscosity: 0.85
        });

        const southWest = this.map.unproject([0, this.mapHeight], this.map.getMaxZoom());
        const northEast = this.map.unproject([this.mapWidth, 0], this.map.getMaxZoom());
        this.bounds = new L.LatLngBounds(southWest, northEast);

        // Keep the view near the map: 10 % of free space around it, so the map
        // can be dragged out from under the side panels but not lost in the void
        this.map.setMaxBounds(this.bounds.pad(0.1));

        this.tileLayer = this.addTileLayer();
        
        this.createScaleControl();
       
        this.createCustomZoomControl();
        
        this.map.setView(this.bounds.getCenter(), this.getInitialZoom());

        this.map.on('zoomend', () => {
            this.updateScaleControl();
        });

        this.updateScaleControl();

        return this.map;
    }

    createCustomZoomControl() {
        const zoomControl = L.control.zoom({
            position: 'bottomright'
        });
        
        zoomControl.addTo(this.map);
        
        setTimeout(() => {
            const zoomContainer = document.querySelector('.leaflet-control-zoom');
            const scaleContainer = document.querySelector('.leaflet-control-scale');
            
            if (zoomContainer && scaleContainer) {
                scaleContainer.parentNode.insertBefore(zoomContainer, scaleContainer);
                
                zoomContainer.style.marginBottom = '5px';
            }
        }, 100);
    }

    createScaleControl() {
        this.scaleControl = L.control({ position: 'bottomright' });
        
        this.scaleControl.onAdd = () => {
            this.scaleContainer = L.DomUtil.create('div', 'leaflet-control-scale');
            this.scaleContainer.style.background = 'rgba(255, 255, 255, 0.85)';
            this.scaleContainer.style.color = '#000000';
            this.scaleContainer.style.padding = '4px 8px';
            this.scaleContainer.style.borderRadius = '4px';
            this.scaleContainer.style.fontSize = '12px';
            this.scaleContainer.style.fontWeight = 'bold';
            this.scaleContainer.style.marginBottom = '10px';
            this.scaleContainer.style.border = '1px solid rgba(0, 0, 0, 0.3)';
            this.scaleContainer.style.textShadow = 'none';
            this.scaleContainer.style.backdropFilter = 'blur(2px)';
            
            return this.scaleContainer;
        };
        
        this.scaleControl.addTo(this.map);
    }

    updateScaleControl() {
        if (!this.scaleContainer) return;

        const maxBarWidth = 100;
        // Screen pixels per image pixel at the current zoom (1 at maxZoom).
        const screenPerImagePx = Math.pow(2, this.map.getZoom() - this.config.maxZoom);
        const milesPerScreenPx = (MAP_WIDTH_MILES / this.mapWidth) / screenPerImagePx;

        const miles = this.niceNumber(maxBarWidth * milesPerScreenPx);
        const barWidth = Math.round(miles / milesPerScreenPx);
        const scaleText = `${miles} ${miles === 1 ? 'миля' : 'миль'}`;
        
        this.scaleContainer.innerHTML = `
            <div style="display: flex; align-items: center; gap: 8px;">
                <div style="display: flex; flex-direction: column; align-items: center;">
                    <div style="width: ${barWidth}px; height: 4px; background: #000000; border: 1px solid #000000;"></div>
                    <div style="color: #000000; font-size: 10px; margin-top: 2px; font-weight: bold;">${scaleText}</div>
                </div>
            </div>
        `;
    }

    // Largest "round" value (1, 2 or 5 x 10^n) that is not above the given one.
    niceNumber(value) {
        if (value <= 1) return 1;
        const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
        const normalized = value / magnitude;
        const step = normalized >= 5 ? 5 : normalized >= 2 ? 2 : 1;
        return step * magnitude;
    }

    // Resolves when the tiles of the current view are loaded (or after the timeout)
    whenTilesReady(timeoutMs = 4000) {
        return new Promise((resolve) => {
            if (!this.tileLayer.isLoading()) {
                resolve();
                return;
            }
            const timer = setTimeout(resolve, timeoutMs);
            this.tileLayer.once('load', () => {
                clearTimeout(timer);
                resolve();
            });
        });
    }

    addTileLayer() {
        const { minZoom, maxZoom, tileSize, format, version } = this.config;

        // ?v=<version> gives new tiles a new address, so the host may cache them
        // for a year (see _headers) and nobody keeps seeing the old ones
        const query = version ? `?v=${version}` : '';

        return L.tileLayer(`${TILES_PATH}/{z}/{x}/{y}.${format}${query}`, {
            minZoom,
            maxZoom,
            noWrap: true,
            bounds: this.bounds,
            tileSize,
            keepBuffer: 4,
            updateWhenZooming: false,
            attribution: '',
            errorTileUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
        }).addTo(this.map);
    }

    percentToLatLng(percentCoords) {
        const x_percent = percentCoords[0];
        const y_percent = percentCoords[1];
        
        const x_px = (x_percent / 100) * this.mapWidth;
        const y_px = (y_percent / 100) * this.mapHeight;
        
        return this.map.unproject([x_px, y_px], this.map.getMaxZoom());
    }

    getInitialZoom() {
        return Math.min(2, this.config.maxZoom);
    }

    resetView() {
        if (this.map && this.bounds) {
            this.map.setView(this.bounds.getCenter(), this.getInitialZoom());
        }
    }

    flyTo(latLng, zoom = this.getInitialZoom()) {
        if (this.map) {
            this.map.flyTo(latLng, zoom);
        }
    }

    getCurrentZoom() {
        return this.map ? this.map.getZoom() : 0;
    }

    onZoomEnd(callback) {
        if (this.map) {
            this.map.on('zoomend', callback);
        }
    }
}

export default new MapService();
