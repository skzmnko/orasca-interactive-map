import { iconUrls, typeNames } from '../core/constants.js';
import MapService from './map-service.js';
import DetailPanelService from './detail-panel-service.js';

class MarkerService {
    constructor() {
        this.icons = {};
    }

    initializeIcons() {
        Object.keys(iconUrls).forEach(type => {
            this.icons[type] = this.createCustomIcon(type);
        });
        
        DetailPanelService.initialize();
        
        console.log('✅ Маркеры инициализированы');
    }

    // The icon has no size of its own: the image is sized by the CSS variable
    // --marker-size (see css/components/markers.css), so changing the zoom
    // never has to rebuild the markers.
    createCustomIcon(type) {
        const typeDisplayName = this.getTypeDisplayName(type);
        
        return L.divIcon({
            className: `custom-icon custom-icon-${type}`,
            html: `<img src="${iconUrls[type]}" alt="${typeDisplayName}" draggable="false">`,
            iconSize: [0, 0]
        });
    }

    getTypeDisplayName(type) {
        return typeNames[type] || type;
    }

    addMarker(location, targetLayer) {
        try {
            const latLng = MapService.percentToLatLng(location.coords);
            
            const marker = L.marker(latLng, {
                icon: this.icons[location.type]
            }).addTo(targetLayer);
            
            location.marker = marker;
            location.latLng = latLng;

            marker.on('click', (e) => {
                if (marker.getPopup()) {
                    marker.closePopup();
                }
                DetailPanelService.showLocation(location);
            });

            return marker;
        } catch (error) {
            console.error(`Error when adding a marker ${location.name}:`, error);
            return null;
        }
    }

    // 16 px at zoom 0, +4 px per zoom level, 32 px from zoom 4 on
    sizeForZoom(zoom) {
        return Math.round(Math.min(32, Math.max(16, 16 + 4 * zoom)));
    }

    applyMarkerSize() {
        const mapElement = document.getElementById('map');
        if (!mapElement) return;
        const size = this.sizeForZoom(MapService.getCurrentZoom());
        mapElement.style.setProperty('--marker-size', `${size}px`);
    }

    setupZoomListener() {
        this.applyMarkerSize();
        MapService.onZoomEnd(() => this.applyMarkerSize());
    }
}

export default new MarkerService();
