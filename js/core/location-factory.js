import idGenerator from './id-generator.js';

class LocationFactory {
    static createLocation(data) {
        const {
            name,
            type,
            coords,
            region,
            description,
            alias,
            family,
            owner
        } = data;

        const locationId = idGenerator.generateId();
        
        return {
            id: locationId,
            name,
            type,
            coords,
            region,
            description,
            alias: alias || '',
            family: family || '',
            owner: owner || '',
            createdAt: new Date().toISOString()
        };
    }

    static createLocations(locationsData) {
        return locationsData.map(data => this.createLocation(data));
    }
}

export default LocationFactory;