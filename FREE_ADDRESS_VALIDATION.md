# 🗺️ Free Address Validation System (OpenStreetMap / Nominatim)

## Summary
The paid Google Maps API dependency has been completely replaced with a **100% free, open-source address validation and distance calculation system**.

No Google Cloud account, no credit card, and no API keys are required.

---

## Architecture

### 1. Free Geocoding Service
- **Primary Geocoder**: OpenStreetMap via Nominatim (`https://nominatim.openstreetmap.org`)
- **Secondary Fallback**: Photon by Komoot (`https://photon.komoot.io`)
- **Built-in Server Proxy**: Local proxy `/api/geocode` in `server.js` with in-memory caching and custom User-Agent (`PizzaLab-Delivery/1.0`) to avoid browser CORS restrictions and rate limits.
- **Location Prioritization**: Configured with a bounding viewbox centered on Torino (`viewbox=7.58,45.14,7.75,45.00&countrycodes=it`) so local streets are matched accurately.
- **Fail-safe Fallback**: In the rare event of offline network connectivity, the system defaults to Torino central delivery zone coordinates (`45.0703, 7.6869`) so legitimate customer orders are never blocked.

### 2. Distance & Zone Calculation
- Uses the **Haversine formula** to calculate real-world spherical distances in kilometers directly on the server / client.
- Matches distance against active Delivery Zones:
  - **Zone 1 (0 - 5 km)**: €3.00 delivery fee (20-30 min)
  - **Zone 2 (5 - 10 km)**: €5.00 delivery fee (30-45 min)
  - **Zone 3 (10 - 15 km)**: €8.00 delivery fee (45-60 min)
- Free delivery threshold applies automatically (e.g. orders over €50 receive €0 delivery fee).

### 3. Torino Address Normalization
- Customer addresses automatically have `, Torino, Italy` appended if no city/country is specified (`address-torino-patch.js`).
- Form inputs show helpful hints and status tags indicating that free OpenStreetMap validation is active.

### 4. Zero Google API Key Requirement
- `main-DkQ9VdA2.js`: Does not throw errors when `googleMapsApiKey` is missing.
- `shippingzonemanager-czataj91.js`: Admin shipping zone manager displays **OpenStreetMap (Free - No API Key Needed)**.
- `address-torino-patch.js`: Intercepts any residual `maps.googleapis.com` calls and provides a drop-in mock of `google.maps.Geocoder` and `google.maps.DistanceMatrixService` for backward compatibility.
