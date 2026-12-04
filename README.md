# TripWeather

**[tripweather.co](https://tripweather.co)**: enter two places and see the weather you'll drive through, hour by hour along the route.

It's a static site with no build step and no backend. Serve the repository root as-is. It's also installable as a home-screen app (PWA).

## How it works

1. **Places:** the Google Maps Geocoder looks up From and To.
2. **Route:** the Google Directions service returns the driving route, using traffic for the chosen departure time.
3. **Stops:** markers are spaced along the route on a log scale, so long trips don't get crowded. Each marker's arrival time comes from the route's own step times.
4. **Weather:** each marker gets the hourly forecast for its arrival time from the National Weather Service API (`api.weather.gov`), which is free, needs no key, and covers the US only. Stops outside the US show a grey "?" pin.

## Files

| File | What it is |
|---|---|
| `index.html` | The page. Loads Google Maps with the API key. |
| `js/script-v4.js` | All the app logic: lookup, route, marker timing, forecasts, icons, popups. |
| `css/style-v4.css` | Styles. |
| `img/logo.png` | Header logo. |
| `img/icons/` | Map marker icons. `nodata.png` is the grey "no forecast" pin. |
| `img/app/` | App icons for the home screen (any, maskable, Apple touch). |
| `manifest.webmanifest` | Installable-app settings: name, icons, full-screen. |
| `sw.js`, `offline.html` | Service worker that shows `offline.html` when there's no connection. |
| `archive/` | Old v1–v3 code and assets. Not used by the site. |

## Settings worth knowing

- **Google Maps API key** (in `index.html`): restricted to `tripweather.co` by HTTP referrer in Google Cloud Console, so the map **won't load routes on localhost**. Testing a real route needs the live site. Traffic-aware routes are billed at Google's higher "Advanced" Directions rate; set a budget alert in Cloud Billing.
- **Rain/snow icon cutoff:** `PRECIP_ICON_MIN_POP` in `js/script-v4.js` (default 30%). Below this chance of precipitation, markers show the sky instead of rain or snow.
- **Offline page:** if you change `offline.html` or its icon, bump `VERSION` at the top of `sw.js` so installed copies update.

## Running locally

```
python -m http.server 8000
```

Then open http://localhost:8000. The page, styles, icons and offline page all work, but routes fail because of the key restriction above.

## Known deprecations (still working, no shutdown dates)

- **Google `DirectionsService`:** deprecated Feb 2026 in favour of the `Route` class (Routes API). It can't be enabled on *new* Cloud projects, so migrate before moving to a new project or key.
- **Google `google.maps.Marker`:** deprecated in favour of `AdvancedMarkerElement`. Worth migrating at the same time as Directions.
- **NWS forecast `icon` field:** used for the picture in popups. Marked deprecated in the NWS API, so if popup pictures ever break, switch them to the local `img/icons/`.

Google has promised at least 12 months' notice before shutting anything down.
