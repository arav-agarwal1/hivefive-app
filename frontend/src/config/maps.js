// Google Maps API configuration.
// The key is read only from the environment (frontend/.env.local); there is no
// hardcoded fallback. If it is missing, map features degrade (Google Maps will
// fail to load and the map components show their error state) instead of
// crashing the whole app.
export const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
export const HAS_GOOGLE_MAPS_KEY = Boolean(GOOGLE_MAPS_API_KEY);

if (!HAS_GOOGLE_MAPS_KEY) {
  console.warn(
    '[HiveFive] VITE_GOOGLE_MAPS_API_KEY is not set. Map and location-picker features are disabled. ' +
    'Copy frontend/.env.example to frontend/.env.local and add a Google Maps JavaScript API key.'
  );
}

export const mapConfig = {
  center: {
    lat: 33.7756, // Default map center (Atlanta, GA)
    lng: -84.3963
  },
  zoom: 15,
  mapTypeControl: true,
  streetViewControl: true,
  fullscreenControl: true
};

// Default map options for hive locations
export const defaultMapOptions = {
  ...mapConfig,
  zoom: 13
};

