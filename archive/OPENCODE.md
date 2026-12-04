# TripWeather

Static road-trip weather site. `index.html`+`js/script.js` = v1 (leaving-time select, buggy polling).
`js/script_v2.js` (active on `index.html`) = v2/v3. `js/script_obf.js` = dead obfuscated copy.
`index-v4.html`+`css/style-v4.css`+`js/script-v4.js` = v4 rewrite (current): Google Geocode +
Directions + `api.weather.gov` hourly forecast, markers spaced log-scale along route.
Weather icon logic: thunder/rain/tornado/snow/cloud keywords. Live at tripweather.co.

## Changes I made (all v4 only, newest last)
1. Built v4: simplified card UI, native form submit, loading/inline-error states,
   summary card + legend, map placeholder, `api.weather.gov` (CORS-safe) w/ cache.
   Key as `YOUR_GOOGLE_MAPS_KEY` placeholder (later replaced with real restricted key).
2. Maps fixes: early `window.initMap` stub (race), `loading=async`,
   `gm_authFailure` friendly message (key needs `tripweather.co/*` referrer),
   `directionsDisplay.setMap`, `"OK"`-only status check, map-ready guards, green banner.
3. Restored leaving-time select (Now/+2h/+8h/+12h from v1) wired to departure, ETAs, forecast.
4. Marker overlap: `DirectionsRenderer({suppressMarkers:true})` (its A/B pins covered ours),
   explicit zIndex ordering.
5. Popups: per-marker place via NWS `relativeLocation` (was all start_address);
   location moved into heading (v1 style); NWS phrasing "X Miles DIR of City, ST"
   via distance/bearing + 16-point compass; redesigned as card (big temp, 64px icon,
   wind/precip/humidity footer from hourly periods).
6. Header: `img/logo.jpg` white-bg lockup briefly, then replaced by transparent
   `img/logo.png` (86px/62px), white banner, visually-hidden h1.
