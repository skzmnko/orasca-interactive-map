import DataService from './services/data-service.js';
import MapService from './services/map-service.js';
import LayerService from './services/layer-service.js';
import MarkerService from './services/marker-service.js';
import SearchService from './services/search-service.js';
import UIService from './services/ui-service.js';
import DetailPanelService from './services/detail-panel-service.js';
import SplashService from './services/splash-service.js';

const isEditMode = new URLSearchParams(window.location.search).has('edit');

async function waitForLeaflet() {
    const maxWaitTime = 10000;
    const startTime = Date.now();
    
    while (typeof L === 'undefined') {
        if (Date.now() - startTime > maxWaitTime) {
            throw new Error('Leaflet did not load for 10 seconds');
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    console.log('✅ Leaflet downloaded');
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
            if (isEditMode) {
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
        await waitForLeaflet();

        await MapService.loadConfig();
        MapService.initialize('map');
        const tilesReady = MapService.whenTilesReady();
        console.log('✅ The map has been initialized');

        this.uiService.showLoading();
        this.locations = await DataService.loadAllLocations();
        this.uiService.hideLoading();

        LayerService.initializeLayers();
        LayerService.addLayersToMap();
        MarkerService.initializeIcons();
        
        this.createMarkers();
        
        this.setupInteractions();
        
        // The start screen opens onto a map whose first tiles are already drawn
        await tilesReady;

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
        
        MarkerService.setupZoomListener(this.locations);
    }

    setupInteractions() {
        this.uiService.initialize();
        LayerService.bindLayerControls();
        SearchService.initialize();

        LayerService.hideGeographicLayers();

        this.setupEditMode();

        setTimeout(() => {
            LayerService.updateLocationCounters();
        }, 100);

        window.mapService = MapService;
        window.layerService = LayerService;
        window.dataService = DataService;
        window.detailPanelService = DetailPanelService;
    }

    // Authoring tools are available at <site>/?edit (desktop only).
    // The code is loaded on demand, so regular visitors never download it.
    async setupEditMode() {
        if (!isEditMode || this.isMobile) return;

        try {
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
