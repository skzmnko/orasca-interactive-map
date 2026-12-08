import DataService from './services/data-service.js';
import MapService from './services/map-service.js';
import LayerService from './services/layer-service.js';
import MarkerService from './services/marker-service.js';
import SearchService from './services/search-service.js';
import UIService from './services/ui-service.js';
import DetailPanelService from './services/detail-panel-service.js';
import SplashService from './services/splash-service.js';
import UrlStateService from './services/url-state-service.js';

const isEditMode = new URLSearchParams(window.location.search).has('edit');

// true: a link with a map position (#z=..&x=..&y=..&l=..) opens straight on the map
// false: everyone sees the start screen first
const SKIP_START_SCREEN_FOR_LINKS = false;

function ensureLeaflet() {
    // leaflet.js is a deferred script placed before this module, so it has already run
    if (typeof L === 'undefined') {
        throw new Error('Leaflet is not loaded');
    }
}

class Application {
    constructor() {
        this.locations = [];
        this.initialized = false;
        this.uiService = null;
        this.isMobile = window.innerWidth <= 768;
    }

    async initialize() {
        try {
            console.log('🚀 Application initialization...');
            if (isEditMode || (SKIP_START_SCREEN_FOR_LINKS && UrlStateService.hasState())) {
                SplashService.skip();
            } else {
                SplashService.initialize();
            }
            this.uiService = new UIService();
            await this.initializeApp();
            SplashService.markReady();
        } catch (error) {
            console.error('❌ Application initialization error:', error);
            SplashService.markFailed();
        }
    }

    async initializeApp() {
        ensureLeaflet();

        // The data is requested at once and loads while the map is being built
        const locationsPromise = DataService.loadAllLocations();

        await MapService.loadConfig();
        MapService.initialize('map');
        console.log('✅ The map has been initialized');

        this.uiService.showLoading();
        this.locations = await locationsPromise;
        this.uiService.hideLoading();

        LayerService.initializeLayers();
        LayerService.addLayersToMap();
        MarkerService.initializeIcons();
        
        this.createMarkers();
        
        this.setupInteractions();
        
        // The start screen opens onto a map whose tiles are already drawn
        await MapService.whenTilesReady();

        this.initialized = true;
        console.log('🎉 The application is completely initialized');
        console.log(`📍 Locations shown: ${this.locations.length}`);
        console.log(`📱 Mobile device: ${this.isMobile ? 'Yes' : 'No'}`);
    }

    createMarkers() {
        this.locations.forEach(location => {
            const targetLayer = LayerService.getLayer(location.type);
            if (targetLayer) {
                MarkerService.addMarker(location, targetLayer);
            }
        });
        
        MarkerService.setupZoomListener();
    }

    setupInteractions() {
        this.uiService.initialize();
        LayerService.bindLayerControls();
        SearchService.initialize();

        LayerService.hideGeographicLayers();

        UrlStateService.initialize(this.locations);

        this.setupEditMode();

        setTimeout(() => {
            LayerService.updateLocationCounters();
        }, 100);

        window.mapService = MapService;
        window.layerService = LayerService;
        window.dataService = DataService;
        window.detailPanelService = DetailPanelService;
    }

    loadStylesheet(href) {
        return new Promise((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            link.onload = resolve;
            link.onerror = () => reject(new Error(`Failed to load ${href}`));
            document.head.appendChild(link);
        });
    }

    // Authoring tools are available at <site>/?edit (desktop only).
    // The code is loaded on demand, so regular visitors never download it.
    async setupEditMode() {
        if (!isEditMode || this.isMobile) return;

        try {
            await this.loadStylesheet('css/components/dm-tools.css');
            const { default: DMToolsPanel } = await import('./services/dm/dm-tools-panel.js');
            DMToolsPanel.initialize();
            window.dmToolsPanel = DMToolsPanel;
            console.log('🛠️ Edit mode: DM tools initialized');
        } catch (error) {
            console.error('❌ Failed to load DM tools:', error);
        }
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    const app = new Application();
    await app.initialize();
});
