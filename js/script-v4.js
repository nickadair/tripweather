/* TripWeather v4 — same idea as v2, simpler UX, no backend needed.
 * Uses Google Maps for route + api.weather.gov (CORS-enabled) for weather.
 * Called by Google Maps callback: initMap()
 */
(function () {
  "use strict";

  var map = null;
  var geocoder = null;
  var directionsDisplay = null;
  var directionsService = null;
  var infoWindow = null;
  var markers = [];
  var searchId = 0; // bumped per search so stale results are ignored
  var startMarker = null;
  var endMarker = null;
  var forecastCache = new Map(); // "lat,lon" -> { periods: [], place: "" }

  function $(id) { return document.getElementById(id); }

  function shortLabel(address) {
    return String(address || "").split(",").slice(0, 2).join(",").trim();
  }

  function compass16(deg) {
    var dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    var d = (((deg % 360) + 360) % 360) / 22.5;
    return dirs[Math.round(d) % 16];
  }

  // Old-version phrasing: "3 Miles NNE of Edgerton, WI". The /points
  // response carries relativeLocation {city, state, distance (m), bearing (deg)}.
  function formatPlace(rel) {
    if (!rel || !rel.city || !rel.state) return "";
    var cityState = rel.city + ", " + rel.state;
    var miles = (rel.distance && typeof rel.distance.value === "number")
      ? rel.distance.value / 1609.344 : NaN;
    var bearing = (rel.bearing && typeof rel.bearing.value === "number")
      ? rel.bearing.value : NaN;
    if (isNaN(miles) || isNaN(bearing) || Math.round(miles) < 1) return cityState;
    return Math.round(miles) + " Miles " + compass16(bearing) + " of " + cityState;
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setStatus(msg, isError, busy) {
    var el = $("status");
    if (!el) return;
    el.className = "status" + (isError ? " error" : "");
    el.innerHTML = busy ? '<span class="spinner" aria-hidden="true"></span>' + escapeHtml(msg) : escapeHtml(msg);
  }

  function setFieldError(inputId, errorId, msg) {
    var input = $(inputId);
    var err = $(errorId);
    if (err) err.textContent = msg || "";
    if (input) {
      if (msg) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  }

  function setBusy(busy, label) {
    var btn = $("goBtn");
    if (!btn) return;
    btn.disabled = !!busy;
    btn.textContent = busy ? label || "Loading…" : "Show weather \u2192";
  }

  // Google Maps entry point (global for ?callback=initMap).
  // index-v4.html defines a window.initMap stub first to avoid the
  // "initMap is not a function" race; the real init runs here.
  function realInit() {
    map = new google.maps.Map($("map"), {
      center: { lat: 41.5, lng: -89.5 },
      zoom: 6
    });
    geocoder = new google.maps.Geocoder();
    // suppressMarkers: true — otherwise the renderer draws its own A/B pins
    // at the origin/destination that sit exactly on top of our weather icons.
    directionsDisplay = new google.maps.DirectionsRenderer({ suppressMarkers: true });
    directionsDisplay.setMap(map);
    directionsService = new google.maps.DirectionsService();
    infoWindow = new google.maps.InfoWindow();
    // Close the popup when clicking anywhere outside it: on the map itself
    // (marker clicks don't fire this) or elsewhere on the page.
    map.addListener("click", function () { infoWindow.close(); });
    document.addEventListener("click", function (e) {
      var mapEl = $("map");
      if (mapEl && !mapEl.contains(e.target)) infoWindow.close();
    });
  }
  window.__twRealInit = realInit;
  if (window.twMapsReady) realInit();

  function mapsReady() {
    return !!(map && geocoder && directionsService && window.google && window.google.maps);
  }

  // Restored from v1: "Leaving Now / in 2 / 8 / 12 hours" select.
  function getLeavingOffsetHours() {
    var sel = $("leaving");
    var h = sel ? parseInt(sel.value, 10) : 0;
    return isNaN(h) ? 0 : h;
  }

  function getDepartureTime() {
    return Date.now() + getLeavingOffsetHours() * 3600 * 1000;
  }

  function clearMarkers() {
    for (var i = 0; i < markers.length; i++) markers[i].setMap(null);
    markers = [];
    startMarker = null;
    endMarker = null;
    if (infoWindow) infoWindow.close();
    if (directionsDisplay) directionsDisplay.setDirections({ routes: [] });
  }

  function addMarker(lat, lng, timeMs, zIndex) {
    var m = new google.maps.Marker({
      position: { lat: lat, lng: lng },
      map: map,
      // Explicit stacking: later stops render above earlier ones instead of
      // relying on the default latitude-based ordering when icons overlap.
      zIndex: (typeof zIndex === "number") ? zIndex : markers.length + 1
    });
    m.time = timeMs;
    // "?" until its forecast arrives, so nothing looks sunny by default.
    m.setIcon(NO_FORECAST_ICON);
    markers.push(m);
    return m;
  }

  function geocodeAddress(address) {
    return new Promise(function (resolve, reject) {
      geocoder.geocode({ address: address }, function (results, status) {
        if (status === "OK" && results && results[0]) resolve(results[0]);
        else reject(new Error(status || "NOT_FOUND"));
      });
    });
  }

  // Below this chance of precipitation, show the sky instead of rain/snow,
  // so "Slight Chance Light Rain" (20%) doesn't look like a wet drive.
  var PRECIP_ICON_MIN_POP = 30;

  // Picks a map icon from an NWS hourly period: its shortForecast text,
  // isDaytime and probabilityOfPrecipitation.
  function iconFor(period) {
    var p = period || {};
    var t = " " + String(p.shortForecast || "").toLowerCase() + " ";
    var day = p.isDaytime !== false;
    var pop = (p.probabilityOfPrecipitation && typeof p.probabilityOfPrecipitation.value === "number")
      ? p.probabilityOfPrecipitation.value : null;
    // Unknown chance: trust the text.
    var likely = pop === null || pop >= PRECIP_ICON_MIN_POP;
    function has(re) { return re.test(t); }
    var I = "./img/icons/";

    if (has(/tornado|funnel/)) return I + "tornado.png";

    // Winter weather before "storm" so snowstorms don't get the thunder icon.
    // "Freezing fog" is fog, not precipitation.
    var winter = has(/snow|sleet|flurr|blizzard|ice pellets|wintry|winter|\bice\b/) ||
      (has(/freezing/) && !has(/freezing fog/));
    if (winter && likely) return I + "snowy.png";

    // Any other "storm" (tropical storm, hurricane) after winter is ruled out.
    var stormy = has(/thunder|t-storm|tstorm|storm|hurricane/);
    if (stormy && likely) return I + "thunderstorm.png";

    var precip = has(/rain|shower|drizzle|sprinkle/);
    if (precip && likely) return I + "rainy.png";

    if (has(/windy|breezy|blustery|gust/)) return I + "wind.png";

    // Sky only from here.
    if (has(/mostly cloudy|\bcloudy\b|overcast|fog|mist/) && !has(/partly cloudy/))
      return I + "cloudy.png";
    if (has(/partly cloudy|partly sunny|mostly sunny|increasing clouds|decreasing clouds/) ||
        ((winter || precip || stormy) && !likely)) {
      // Unlikely precipitation still means some clouds around.
      if (has(/mostly sunny/)) return day ? I + "sunny.png" : I + "moonstar.png";
      return day ? I + "cloudysunny.png" : I + "moonstar.png";
    }
    return day ? I + "sunny.png" : I + "moonstar.png";
  }

  function cacheKey(lat, lng) {
    return lat.toFixed(2) + "," + lng.toFixed(2);
  }

  // Resolves per-coordinate forecast + place name. The /points response
  // includes relativeLocation (city/state), so each marker gets its OWN
  // location instead of sharing the route's start address.
  function fetchHourlyPeriods(lat, lng) {
    var key = cacheKey(lat, lng);
    if (forecastCache.has(key)) return Promise.resolve(forecastCache.get(key));
    var pointUrl = "https://api.weather.gov/points/" + lat.toFixed(4) + "," + lng.toFixed(4);
    var entry = { periods: [], place: "" };
    return fetch(pointUrl, { headers: { Accept: "application/geo+json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("outside US");
        return r.json();
      })
      .then(function (point) {
        var props = (point && point.properties) || {};
        var rel = (props.relativeLocation && props.relativeLocation.properties) || {};
        entry.place = formatPlace(rel);
        var hourlyUrl = props.forecastHourly;
        if (!hourlyUrl) throw new Error("no hourly");
        return fetch(hourlyUrl, { headers: { Accept: "application/geo+json" } });
      })
      .then(function (r) {
        if (!r.ok) throw new Error("forecast failed");
        return r.json();
      })
      .then(function (fc) {
        entry.periods = (fc.properties && fc.properties.periods) || [];
        forecastCache.set(key, entry);
        return entry;
      });
  }

  function closestPeriod(periods, timeMs) {
    var best = null;
    var bestDiff = Infinity;
    for (var i = 0; i < periods.length; i++) {
      var t = new Date(periods[i].startTime).getTime();
      var d = Math.abs(t - timeMs);
      if (d < bestDiff) { bestDiff = d; best = periods[i]; }
      if (t >= timeMs) break; // periods are chronological; first at/after time is usually best
    }
    return best;
  }

  // fallbackName is only used when the weather API has no place for the
  // coordinate (start/end markers pass the route's own addresses).
  var NO_FORECAST_ICON = "./img/icons/nodata.png";
  var DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  // Popup/tooltip time format: "About 12:55 PM, Friday 12/4".
  // Rounded to the nearest 5 minutes: the ETA is an estimate, so seconds
  // (or exact minutes) would suggest more precision than there is.
  // Display only; marker.time stays exact for forecast lookups.
  var FIVE_MIN_MS = 5 * 60 * 1000;
  function formatWhen(timeMs) {
    var d = new Date(Math.round(timeMs / FIVE_MIN_MS) * FIVE_MIN_MS);
    var time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return "About " + time + ", " + DAY_NAMES[d.getDay()] + " " + (d.getMonth() + 1) + "/" + d.getDate();
  }

  // Resolves true when the marker got a forecast, false when it didn't
  // (outside NWS coverage, or the API failed). Never rejects.
  function getWeather(marker, fallbackName) {
    var lat = marker.getPosition().lat();
    var lng = marker.getPosition().lng();
    return fetchHourlyPeriods(lat, lng).then(function (entry) {
      var periods = entry.periods;
      var p = closestPeriod(periods, marker.time);
      if (!p) throw new Error("no period");
      var text = p.shortForecast || "";
      var temp = (p.temperature != null ? p.temperature + "\u00B0" + (p.temperatureUnit || "F") : "");
      marker.setIcon(iconFor(p));
      var when = formatWhen(marker.time);
      var where = entry.place || fallbackName || (lat.toFixed(2) + ", " + lng.toFixed(2));
      var title = when + " : " + text + (temp ? " " + temp : "");
      marker.setTitle(title);
      // Store popup HTML; single shared InfoWindow avoids dozens of open windows
      var wind = p.windSpeed || "";
      if (p.windDirection) wind += (wind ? " " : "") + p.windDirection;
      var precip = (p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value != null)
        ? p.probabilityOfPrecipitation.value + "% precip" : "";
      var humid = (p.relativeHumidity && p.relativeHumidity.value != null)
        ? p.relativeHumidity.value + "% humidity" : "";
      var metaBits = [];
      if (wind) metaBits.push(wind);
      if (precip) metaBits.push(precip);
      if (humid) metaBits.push(humid);
      var meta = metaBits.join(" \u2022 ");
      marker._popupHtml =
        '<div class="tw-popup">' +
          '<div class="tw-where">' + escapeHtml(where) + "</div>" +
          '<div class="tw-when">' + escapeHtml(when) + "</div>" +
          '<div class="tw-body">' +
            (p.icon ? '<img src="' + escapeHtml(p.icon) + '" alt="">' : "") +
            '<div class="tw-main"><div class="tw-temp">' + escapeHtml(temp) + "</div>" +
            '<div class="tw-cond">' + escapeHtml(text) + "</div></div>" +
          "</div>" +
          (meta ? '<div class="tw-meta">' + escapeHtml(meta) + "</div>" : "") +
        "</div>";
      marker.addListener("click", function () {
        infoWindow.setContent(marker._popupHtml);
        infoWindow.open(map, marker);
      });
      return true;
    }).catch(function () {
      // Grey "?" pin rather than leaving a misleading sunny icon.
      marker.setIcon(NO_FORECAST_ICON);
      var when = formatWhen(marker.time);
      marker.setTitle(when + " : No forecast available");
      marker._popupHtml =
        '<div class="tw-popup">' +
          '<div class="tw-where">' + escapeHtml(fallbackName || "Along your route") + "</div>" +
          '<div class="tw-when">' + escapeHtml(when) + "</div>" +
          '<div class="tw-cond">No forecast here. The National Weather Service only covers the US.</div>' +
        "</div>";
      marker.addListener("click", function () {
        infoWindow.setContent(marker._popupHtml);
        infoWindow.open(map, marker);
      });
      return false;
    });
  }

  function fitBounds() {
    var b = new google.maps.LatLngBounds();
    b.extend(startMarker.getPosition());
    b.extend(endMarker.getPosition());
    map.fitBounds(b);
  }

  function showSummary(miles, hours, arrival, offsetH) {
    var card = $("summary");
    var main = $("summaryMain");
    if (!card || !main) return;
    var arrivalStr = arrival.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    // Name the day unless you arrive today: "arrive ~Sat 12:44 PM".
    var today = new Date();
    if (arrival.toDateString() !== today.toDateString()) {
      arrivalStr = arrival.toLocaleDateString([], { weekday: "short" }) + " " + arrivalStr;
    }
    var prefix = offsetH > 0 ? "Leave in " + offsetH + " hr \u2022 " : "";
    main.textContent = prefix + Math.round(miles) + " mi \u2022 " + hours.toFixed(1) + " hr drive \u2022 arrive ~" + arrivalStr;
    // Long drives: the times above assume no stops at all.
    var note = $("summaryNote");
    if (note) {
      note.textContent = hours >= 4
        ? "Times assume nonstop driving. Allow extra time for stops."
        : "";
      note.hidden = hours < 4;
    }
    card.hidden = false;
    var ph = $("mapPlaceholder");
    if (ph) ph.hidden = true;
  }

  // Returns timeAt(fraction of route distance) -> clock time in ms.
  // Uses each step's own distance/duration, so slow city stretches and fast
  // highway stretches get realistic times instead of one average speed.
  // Steps don't carry traffic, so their times are scaled to match driveSec
  // (the leg's traffic-aware duration when available).
  function buildRouteTimeline(leg, driveSec, departBase) {
    var steps = leg.steps || [];
    var totalM = leg.distance.value;
    var stepSecSum = 0;
    for (var s = 0; s < steps.length; s++) stepSecSum += steps[s].duration.value;
    var scale = stepSecSum > 0 ? driveSec / stepSecSum : 1;
    // Cumulative [metres, seconds] at the end of each step
    var pts = [[0, 0]];
    var m = 0, sec = 0;
    for (var j = 0; j < steps.length; j++) {
      m += steps[j].distance.value;
      sec += steps[j].duration.value * scale;
      pts.push([m, sec]);
    }
    return function (frac) {
      if (pts.length < 2 || totalM <= 0) return departBase + frac * driveSec * 1000;
      var target = Math.min(1, Math.max(0, frac)) * totalM;
      for (var i = 1; i < pts.length; i++) {
        if (target <= pts[i][0] || i === pts.length - 1) {
          var d0 = pts[i - 1][0], d1 = pts[i][0];
          var r = d1 > d0 ? Math.min(1, (target - d0) / (d1 - d0)) : 1;
          return departBase + (pts[i - 1][1] + r * (pts[i][1] - pts[i - 1][1])) * 1000;
        }
      }
      return departBase + driveSec * 1000;
    };
  }

  function routeAndMark(departBase) {
    setStatus("Finding route…", false, true);
    setBusy(true, "Finding route…");
    var offsetH = getLeavingOffsetHours();
    var req = {
      origin: startMarker.getPosition(),
      destination: endMarker.getPosition(),
      travelMode: google.maps.TravelMode.DRIVING,
      // Traffic-aware duration (leg.duration_in_traffic) for the chosen
      // departure. Google rejects past times, so never send one.
      drivingOptions: {
        departureTime: new Date(Math.max(departBase, Date.now() + 60 * 1000)),
        trafficModel: google.maps.TrafficModel.BEST_GUESS
      }
    };
    directionsService.route(req, function (response, status) {
      if (status !== "OK") {
        setBusy(false);
        setStatus("Couldn't find a driving route. Try different places.", true, false);
        return;
      }
      directionsDisplay.setDirections(response);
      var leg = response.routes[0].legs[0];
      var miles = leg.distance.value / 1609.344;
      var driveSec = (leg.duration_in_traffic && leg.duration_in_traffic.value) || leg.duration.value;
      var hours = driveSec / 3600;
      var arrival = new Date(departBase + driveSec * 1000);
      endMarker.time = arrival.getTime();
      showSummary(miles, hours, arrival, offsetH);

      // Markers spaced along route; log scale keeps long trips readable
      if (miles >= 5) {
        var n = Math.max(2, Math.round(Math.log(miles) * 1.5));
        var stepMi = miles / n;
        var path = response.routes[0].overview_path;
        var timeAt = buildRouteTimeline(leg, driveSec, departBase);
        var totalPathMi = 0;
        for (var k = 1; k < path.length; k++) {
          totalPathMi += google.maps.geometry.spherical.computeDistanceBetween(path[k - 1], path[k]) / 1609.344;
        }
        var lastPos = startMarker.getPosition();
        var alongMi = 0;
        for (var i = 0; i < path.length; i++) {
          if (i > 0) alongMi += google.maps.geometry.spherical.computeDistanceBetween(path[i - 1], path[i]) / 1609.344;
          var segMi = google.maps.geometry.spherical.computeDistanceBetween(lastPos, path[i]) / 1609.344;
          if (segMi >= stepMi) {
            // overview_path is simplified (slightly shorter than the real
            // road), so convert to a fraction of the way along the route.
            var frac = totalPathMi > 0 ? alongMi / totalPathMi : 0;
            addMarker(path[i].lat(), path[i].lng(), timeAt(frac));
            lastPos = path[i];
          }
        }
      }
      setStatus("Checking weather along your route…", false, true);
      setBusy(true, "Checking weather…");
      // Start/end markers know their own addresses; intermediate stops use
      // the weather API's per-coordinate place (or coordinates as fallback).
      var jobs = [
        getWeather(startMarker, shortLabel(leg.start_address)),
        getWeather(endMarker, shortLabel(leg.end_address))
      ];
      for (var j = 0; j < markers.length; j++) {
        if (markers[j] !== startMarker && markers[j] !== endMarker) jobs.push(getWeather(markers[j]));
      }
      var thisSearch = searchId;
      Promise.all(jobs).then(function (results) {
        if (thisSearch !== searchId) return; // a newer search has started
        setBusy(false);
        var missing = results.filter(function (ok) { return !ok; }).length;
        if (missing === results.length) {
          setStatus("No forecasts for this route. The National Weather Service only covers the US.", true, false);
        } else if (missing > 0) {
          setStatus(missing + " of " + results.length + " stops have no forecast (grey ? pins, outside the US). " +
            "Click any icon for details.", false, false);
        } else {
          setStatus("Click any icon for details.", false, false);
        }
      });
    });
  }

  // Form submit — the only action. Obvious, Enter-friendly, no inline handlers.
  function onSubmit(e) {
    if (e) e.preventDefault();
    setFieldError("from", "fromError", "");
    setFieldError("to", "toError", "");
    var from = $("from").value.trim();
    var to = $("to").value.trim();
    if (!from) { setFieldError("from", "fromError", "Enter a starting place."); $("from").focus(); return; }
    if (!to) { setFieldError("to", "toError", "Enter a destination."); $("to").focus(); return; }
    if (window.twMapsAuthFailed) {
      setStatus("Map key isn't authorized for this site. Add this URL to the key's HTTP referrers.", true, false);
      return;
    }
    if (!mapsReady()) {
      setStatus("Map is still loading… wait a second and try again.", true, false);
      return;
    }
    searchId++;
    clearMarkers();
    $("summary").hidden = true;
    setStatus("Looking up places…", false, true);
    setBusy(true, "Looking up places…");
    var depart = getDepartureTime();
    // Tag each lookup's failure with its field so the error lands on the
    // field that actually failed.
    function lookup(address, field) {
      return geocodeAddress(address).catch(function (err) {
        err.field = field;
        throw err;
      });
    }
    lookup(from, "from").then(function (rFrom) {
      return lookup(to, "to").then(function (rTo) { return { rFrom: rFrom, rTo: rTo }; });
    }).then(function (r) {
      startMarker = addMarker(r.rFrom.geometry.location.lat(), r.rFrom.geometry.location.lng(), depart, 1);
      endMarker = addMarker(r.rTo.geometry.location.lat(), r.rTo.geometry.location.lng(), depart, 2);
      fitBounds();
      routeAndMark(depart);
    }).catch(function (err) {
      setBusy(false);
      if (!$("from").value.trim() || !$("to").value.trim()) return;
      var field = err && err.field;
      if (field === "from") {
        setFieldError("from", "fromError", "Couldn't find that place. Try CITY, ST.");
        setStatus("Couldn't find that starting place.", true, false);
        $("from").focus();
      } else if (field === "to") {
        setFieldError("to", "toError", "Couldn't find that place. Try CITY, ST.");
        setStatus("Couldn't find that destination.", true, false);
        $("to").focus();
      } else {
        setStatus("Something went wrong finding your trip. Please try again.", true, false);
      }
    });
  }

  function wire() {
    var form = $("locationForm");
    if (form) form.addEventListener("submit", onSubmit);
    var swap = $("swapBtn");
    if (swap) swap.addEventListener("click", function () {
      var f = $("from"), t = $("to");
      var tmp = f.value; f.value = t.value; t.value = tmp;
      f.focus();
    });
    var ex = $("exampleBtn");
    if (ex) ex.addEventListener("click", function () {
      $("from").value = "Madison, WI";
      $("to").value = "Chicago, IL";
      onSubmit();
    });
    var loc = $("locateBtn");
    if (loc) loc.addEventListener("click", function () {
      if (!mapsReady()) { setStatus("Map is still loading… wait a second and try again.", true, false); return; }
      if (!navigator.geolocation) { setStatus("Your browser doesn't support location.", true, false); return; }
      setStatus("Using your location…", false, true);
      navigator.geolocation.getCurrentPosition(function (pos) {
        var g = new google.maps.Geocoder();
        g.geocode({ location: { lat: pos.coords.latitude, lng: pos.coords.longitude } }, function (res, st) {
          if (st === "OK" && res[0]) $("from").value = res[0].formatted_address;
          else $("from").value = pos.coords.latitude.toFixed(4) + ", " + pos.coords.longitude.toFixed(4);
          setStatus("Now enter your destination.", false, false);
          $("to").focus();
        });
      }, function () { setStatus("Couldn't get your location. Type it instead.", true, false); });
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();

  // Expose for tests / inline fallback
  window.TripWeatherV4 = { onSubmit: onSubmit };

  // Installable app: the service worker only adds an offline page (sw.js).
  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () { /* site works without it */ });
    });
  }
})();
