// nvBenz — Fill-up entry (one-handed, single-screen)
//
// Input model:
//   pricePerLiter = how much 1 liter costs (€/l)
//   totalCost     = total euros paid
//   liters        = derived: totalCost / pricePerLiter (auto-calculated)
//   lat/lng       = GPS position captured automatically (or set via the
//                   location widget: decimal, DMS, plus code, OSM link)
//
// Numeric inputs are type="text" with inputmode="decimal" so the iOS
// keypad accepts BOTH "1.75" and "1,75" (European locale comma).

import { getFuelTypes, getFillups, saveFillup as saveFillupDb, getSetting, setActiveVehicleId, getVehicleWithMostRecentFillup } from '../db.js';
import { iconChevronLeft, iconMyLocation, iconLocationOn } from '../icons.js';
import { showToast, navigate } from '../router.js';

// Parse a numeric string that may use comma or dot as decimal separator
function parseDecimal(str) {
  if (str === '' || str === null || str === undefined) return 0;
  const normalized = String(str).replace(',', '.');
  const v = parseFloat(normalized);
  return isNaN(v) ? 0 : v;
}

// ---------- geocode display helpers ----------

// Decimal degrees -> "45° 27' 51" N" style
function toDms(value, isLat) {
  const hemi = isLat ? (value >= 0 ? 'N' : 'S') : (value >= 0 ? 'E' : 'W');
  const abs = Math.abs(value);
  let d = Math.floor(abs);
  let m = Math.floor((abs - d) * 60);
  let s = Math.round(((abs - d) * 60 - m) * 60);
  if (s === 60) { s = 0; m += 1; }
  if (m === 60) { m = 0; d += 1; }
  return `${d}\u00B0 ${m}' ${s}" ${hemi}`;
}

// Open Location Code (Plus Code) — an open standard (Apache-2.0, originally
// open-sourced by Google; the same codes Organic Maps shows). 10-char code.
const OLC_ALPHABET = '23456789CFGHJMPQRVWX';
const OLC_PAIR_RES = [20.0, 1.0, 0.05, 0.0025, 0.000125];
function plusCodeEncode(lat, lng) {
  const la = Math.max(-90, Math.min(90, lat)) + 90;
  const lo = Math.max(-180, Math.min(180, lng)) + 180;
  let code = '';
  let x = la, y = lo;
  for (let i = 0; i < 5; i++) {
    const dx = Math.floor(x / OLC_PAIR_RES[i]);
    const dy = Math.floor(y / OLC_PAIR_RES[i]);
    x -= dx * OLC_PAIR_RES[i];
    y -= dy * OLC_PAIR_RES[i];
    code += OLC_ALPHABET[dx] + OLC_ALPHABET[dy];
  }
  return code.slice(0, 8) + '+' + code.slice(8);
}

// Parse pasted coordinates: "45.46, 9.19", "45.4642,9.19",
// an osm.org URL like https://www.openstreetmap.org/#map=17/45.4642/9.1900,
// or a plus code "8FRH9MF6+W7" (decoded via the reverse grid walk).
function parseLocationInput(text) {
  if (!text) return null;
  const t = text.trim();

  // OSM URL with #map=zoom/lat/lng
  const mapMatch = t.match(/#map=\d+\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
  if (mapMatch) return { lat: parseFloat(mapMatch[1]), lng: parseFloat(mapMatch[2]) };

  // Plus code (10 chars + separator, possibly with locality) e.g. "8FRH9MF6+W7"
  const olcMatch = t.toUpperCase().match(/([23456789CFGHJMPQRVWX]{8}\+[23456789CFGHJMPQRVWX]{2,})/);
  if (olcMatch) {
    const decoded = plusCodeDecode(olcMatch[1]);
    if (decoded) return decoded;
  }

  // Decimal pair "lat, lng" (comma or dot decimals, tolerant separators)
  const pair = t.match(/(-?\d+(?:[.,]\d+)?)[,\s;]+(-?\d+(?:[.,]\d+)?)/);
  if (pair) {
    const lat = parseFloat(pair[1].replace(',', '.'));
    const lng = parseFloat(pair[2].replace(',', '.'));
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return { lat, lng };
  }
  return null;
}

// Decode a full 10-char plus code to a {lat, lng} center point
function plusCodeDecode(code) {
  const clean = code.replace('+', '');
  if (clean.length < 10) return null;
  let lat = -90, lng = -180;
  for (let i = 0; i < 5; i++) {
    const dx = OLC_ALPHABET.indexOf(clean[i * 2]);
    const dy = OLC_ALPHABET.indexOf(clean[i * 2 + 1]);
    if (dx < 0 || dy < 0) return null;
    lat += dx * OLC_PAIR_RES[i];
    lng += dy * OLC_PAIR_RES[i];
  }
  return { lat: lat + OLC_PAIR_RES[4] / 2, lng: lng + OLC_PAIR_RES[4] / 2 };
}

// ---------- state ----------

let state = {
  vehicleId: null,
  date: '',
  odo: '',
  pricePerLiter: '',   // entry currency
  totalCost: '',       // entry currency
  liters: '',          // derived
  fuelType: '',
  full: true,
  notes: '',
  lat: null,
  lng: null,
  entrySymbol: '€',    // symbol shown on the fill-up form labels
  factor: 1            // entry currency units per 1 EUR (storage is always EUR)
};

let fuelTypes = [];

export async function renderFillup() {
  const container = document.getElementById('view-fillup');
  fuelTypes = await getFuelTypes();

  // Order fuel types: diesel, diesel+, hvo first, then unleaded 95, 98, then rest
  const ordered = [...fuelTypes].sort((a, b) => {
    const pa = fuelPriority(a.name);
    const pb = fuelPriority(b.name);
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name);
  });

  // Use active vehicle, or default to most recent fillup vehicle
  let activeId = await getSetting('activeVehicleId', null);
  let activeVehicle = null;
  if (activeId) {
    const vehicles = await (await import('../db.js')).getVehicles();
    activeVehicle = vehicles.find((v) => String(v.id) === String(activeId));
  }
  if (!activeVehicle) {
    activeVehicle = await getVehicleWithMostRecentFillup();
    if (activeVehicle) {
      await setActiveVehicleId(activeVehicle.id);
      activeId = activeVehicle.id;
    }
  }
  state.vehicleId = activeVehicle ? activeVehicle.id : null;

  // Entry currency: labels on this form use the selected currency, but the
  // stored cost is always converted to EUR via the factor from Settings.
  const entryCurrency = await getSetting('currency', 'EUR');
  const storedFactor = await getSetting('currencyFactor', null);
  state.entrySymbol = entryCurrency === 'EUR' ? '€' : entryCurrency === 'USD' ? '$' : entryCurrency === 'GBP' ? '£' : entryCurrency;
  state.factor = entryCurrency === 'EUR' ? 1 : (storedFactor && storedFactor > 0 ? storedFactor : 1);

  const now = new Date();
  const tzOffset = now.getTimezoneOffset() * 60000;
  const localISO = new Date(now - tzOffset).toISOString().slice(0, 16);
  state.date = localISO;

  let suggestedOdo = '';
  if (state.vehicleId) {
    const vFillups = await getFillups(state.vehicleId);
    const last = vFillups[vFillups.length - 1];
    if (last) suggestedOdo = (parseFloat(last.odo) || 0).toFixed(0);
  }
  state.odo = suggestedOdo;
  state.pricePerLiter = '';
  state.totalCost = '';
  state.liters = '';
  state.fuelType = ordered.length ? ordered[0].name : '';
  state.full = true;
  state.notes = '';
  state.lat = null;
  state.lng = null;

  render(container, ordered);

  // Automatic GPS: try to capture the position silently. If permission was
  // already granted this fills instantly; on failure (denied/offline) the
  // location stays empty and the manual locate button remains available.
  autoLocate();
}

function autoLocate() {
  if (!('geolocation' in navigator)) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.lat = +pos.coords.latitude.toFixed(5);
      state.lng = +pos.coords.longitude.toFixed(5);
      updateLocField();
    },
    () => { /* denied or unavailable — leave empty */ },
    { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
  );
}

function updateLocField() {
  const el = document.getElementById('fu-latlng');
  if (!el) return;
  if (state.lat != null && state.lng != null) {
    el.value = `${state.lat.toFixed(5)}, ${state.lng.toFixed(5)}`;
  } else {
    el.value = '';
  }
}

function fuelPriority(name) {
  const n = name.toLowerCase();
  if (n === 'diesel') return 0;
  if (n === 'diesel+') return 1;
  if (n === 'hvo') return 2;
  if (n === 'unleaded 95') return 3;
  if (n === 'unleaded 98') return 4;
  return 99;
}

function render(container, ordered) {
  let fuelSelect = '<select id="fu-fuel-type" class="select-dropdown">';
  for (const ft of ordered) {
    fuelSelect += `<option value="${escapeHtml(ft.name)}" ${ft.name === state.fuelType ? 'selected' : ''}>${escapeHtml(ft.name)}</option>`;
  }
  fuelSelect += '</select>';

  const fullChecked = state.full ? 'checked' : '';

  // Derive liters preview
  const ppl = parseDecimal(state.pricePerLiter);
  const tc = parseDecimal(state.totalCost);
  let litersPreview = '';
  if (ppl > 0 && tc > 0) {
    litersPreview = (tc / ppl).toFixed(2);
  }

  const sym = state.entrySymbol;
  const locValue = (state.lat != null && state.lng != null) ? `${state.lat.toFixed(5)}, ${state.lng.toFixed(5)}` : '';

  container.innerHTML = `
    <div class="header" style="position:static; border-bottom:none; margin-bottom:12px; padding-top:0;">
      <button class="back-btn" onclick="app.goHome()">${iconChevronLeft(24)}</button>
      <h1>New fill-up</h1>
    </div>

    <form id="fu-form" class="fu-compact">
      <div class="input-pair">
        <div class="form-group half">
          <label>Odometer (km)</label>
          <input type="text" id="fu-odo" class="big-input placeholder-muted" value="" placeholder="${escapeHtml(state.odo)}" inputmode="decimal" autocomplete="off">
        </div>
        <div class="form-group half">
          <label>Fuel type</label>
          ${fuelSelect}
        </div>
      </div>

      <div class="input-pair">
        <div class="form-group half">
          <label>Fuel Price (${sym}/l)</label>
          <input type="text" id="fu-ppl" class="big-input placeholder-muted" value="${escapeHtml(state.pricePerLiter)}" placeholder="0.00" inputmode="decimal" autocomplete="off">
        </div>
        <div class="form-group half">
          <label>Cost (${sym})</label>
          <input type="text" id="fu-total" class="big-input placeholder-muted" value="${escapeHtml(state.totalCost)}" placeholder="0.00" inputmode="decimal" autocomplete="off">
        </div>
      </div>

      <div class="input-pair">
        <div class="form-group half">
          <label>Liters (calculated)</label>
          <input type="text" id="fu-liters" class="big-input" readonly style="background:var(--bg-tertiary); color:var(--text-secondary);">
        </div>
        <div class="form-group half">
          <label>Date &amp; time</label>
          <input type="datetime-local" id="fu-date" value="${escapeHtml(state.date)}">
        </div>
      </div>

      <div class="toggle-row">
        <input type="checkbox" id="fu-full" ${fullChecked} onchange="app.toggleFull()">
        <label for="fu-full">Full tank</label>
      </div>

      <div class="form-group">
        <label>Notes</label>
        <input type="text" id="fu-notes" value="${escapeHtml(state.notes)}" placeholder="e.g. Eni station">
      </div>

      <div class="form-group">
        <label>Location</label>
        <div class="loc-row">
          <input type="text" id="fu-latlng" class="loc-field loc-select-field" readonly value="${escapeHtml(locValue)}" placeholder="tap to set location">
          <button type="button" class="icon-btn loc-btn" id="btn-locate" title="Use GPS">${iconMyLocation(20)}</button>
        </div>
      </div>

      <button type="submit" class="btn-primary" id="fu-save">Save</button>
    </form>
  `;

  const el = (id) => document.getElementById(id);
  // Odometer: the gray placeholder shows the previous reading; state.odo
  // keeps that suggestion until the user actually types, so an untouched
  // field saves with the previous odometer.
  el('fu-odo').addEventListener('input', (e) => {
    if (e.target.value !== '') state.odo = e.target.value;
    else state.odo = e.target.placeholder;
  });
  el('fu-fuel-type').addEventListener('change', (e) => { state.fuelType = e.target.value; });
  el('fu-ppl').addEventListener('input', (e) => {
    state.pricePerLiter = e.target.value;
    updateLitersPreview();
  });
  el('fu-total').addEventListener('input', (e) => {
    state.totalCost = e.target.value;
    updateLitersPreview();
  });
  el('fu-date').addEventListener('input', (e) => { state.date = e.target.value; });
  el('fu-notes').addEventListener('input', (e) => { state.notes = e.target.value; });

  function updateLitersPreview() {
    const ppl = parseDecimal(state.pricePerLiter);
    const tc = parseDecimal(state.totalCost);
    const litersEl = el('fu-liters');
    if (ppl > 0 && tc > 0) litersEl.value = (tc / ppl).toFixed(2);
    else litersEl.value = '';
  }
  updateLitersPreview();

  // Location: tap the field to open the picker widget; GPS button locates
  el('fu-latlng').addEventListener('click', openLocationModal);
  el('btn-locate').addEventListener('click', () => {
    showToast('Locating…');
    autoLocate();
  });

  el('fu-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveFillup();
  });
}

// ---------- location picker widget ----------

// Reusable location picker: opens the modal pre-filled with lat/lng and
// calls onSet(lat, lng) — null/null when the user clears the location.
// Used by both the fill-up form and the edit modal in fillup-list.js.
export function openLocationPicker(lat, lng, onSet) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.onclick = (e) => { if (e.target === modal) document.body.removeChild(modal); };

  const content = document.createElement('div');
  content.className = 'modal modal-form';
  content.innerHTML = `
    <h2>Fill-up location</h2>
    <div class="modal-scroll">
      <div class="input-pair">
        <div class="form-group half">
          <label>Latitude</label>
          <input type="text" id="loc-lat" inputmode="decimal" value="${lat != null ? lat : ''}" placeholder="45.4642">
        </div>
        <div class="form-group half">
          <label>Longitude</label>
          <input type="text" id="loc-lng" inputmode="decimal" value="${lng != null ? lng : ''}" placeholder="9.1900">
        </div>
      </div>
      <div class="form-group">
        <label>Paste coordinates, an osm.org link, or a plus code</label>
        <input type="text" id="loc-paste" placeholder="e.g. 45.46, 9.19 / osm.org link / 8FRH9MF6+W7">
      </div>
      <div class="loc-alt" id="loc-alt"></div>
      <button type="button" class="btn-secondary" id="btn-open-osm" style="width:100%">Open in OpenStreetMap</button>
    </div>
    <div class="modal-actions">
      <button type="button" class="btn-secondary" onclick="this.closest('.modal-overlay').remove()">Cancel</button>
      <button type="button" class="btn-primary" id="btn-loc-save">Set location</button>
    </div>
  `;
  modal.appendChild(content);
  document.body.appendChild(modal);

  const el = (id) => document.getElementById(id);

  // Alternative format display (DMS / plus code / osm link)
  const refreshAlt = () => {
    const lat = parseDecimal(el('loc-lat').value);
    const lng = parseDecimal(el('loc-lng').value);
    const alt = el('loc-alt');
    if (lat !== 0 || lng !== 0) {
      alt.innerHTML = `
        <div class="loc-alt-row"><span class="loc-alt-name">DMS</span><span class="loc-alt-val">${toDms(lat, true)} ${toDms(lng, false)}</span></div>
        <div class="loc-alt-row"><span class="loc-alt-name">Plus code</span><span class="loc-alt-val">${plusCodeEncode(lat, lng)}</span></div>
        <div class="loc-alt-row"><span class="loc-alt-name">osm.org</span><span class="loc-alt-val">openstreetmap.org/#map=17/${lat.toFixed(5)}/${lng.toFixed(5)}</span></div>
      `;
    } else {
      alt.innerHTML = '';
    }
  };
  el('loc-lat').addEventListener('input', refreshAlt);
  el('loc-lng').addEventListener('input', refreshAlt);
  refreshAlt();

  // Paste parser: fills the lat/lng inputs from any accepted format
  el('loc-paste').addEventListener('input', (e) => {
    const parsed = parseLocationInput(e.target.value);
    if (parsed) {
      el('loc-lat').value = parsed.lat.toFixed(5);
      el('loc-lng').value = parsed.lng.toFixed(5);
      refreshAlt();
      showToast('Location parsed');
    }
  });

  el('btn-open-osm').addEventListener('click', () => {
    const lat = parseDecimal(el('loc-lat').value);
    const lng = parseDecimal(el('loc-lng').value);
    if (lat === 0 && lng === 0) { showToast('Enter coordinates first', 'error'); return; }
    window.open(`https://www.openstreetmap.org/#map=17/${lat}/${lng}`, '_blank');
  });

  el('btn-loc-save').addEventListener('click', () => {
    const lat = parseDecimal(el('loc-lat').value);
    const lng = parseDecimal(el('loc-lng').value);
    let result;
    if ((lat === 0 && lng === 0) || isNaN(lat) || isNaN(lng)) {
      result = { lat: null, lng: null }; // both zero/invalid = clear the location
    } else {
      result = { lat: +lat.toFixed(5), lng: +lng.toFixed(5) };
    }
    document.body.removeChild(modal);
    onSet(result.lat, result.lng);
    showToast('Location set', 'success');
  });
}

// Fill-up form wrapper around the shared picker
function openLocationModal() {
  openLocationPicker(state.lat, state.lng, (lat, lng) => {
    state.lat = lat;
    state.lng = lng;
    updateLocField();
  });
}

// ---------- save ----------

export function toggleFull() { state.full = !state.full; }

export async function saveFillup() {
  if (!state.vehicleId) {
    showToast('No vehicle selected. Add one in Vehicles first.', 'error');
    return;
  }
  const odo = parseDecimal(state.odo);
  const ppl = parseDecimal(state.pricePerLiter);
  const totalCost = parseDecimal(state.totalCost);

  if (!odo || odo <= 0) {
    showToast('Enter odometer', 'error');
    return;
  }
  if (!ppl || ppl <= 0) {
    showToast('Enter price per liter', 'error');
    return;
  }
  if (!totalCost || totalCost <= 0) {
    showToast('Enter total paid', 'error');
    return;
  }

  const liters = (totalCost / ppl).toFixed(2);
  // Convert the entered total to EUR for storage (factor = entry units per 1 EUR)
  const costEur = state.factor > 0 ? totalCost / state.factor : totalCost;

  const fillup = {
    vehicleId: state.vehicleId,
    date: state.date || new Date().toISOString().slice(0, 16),
    odo: odo.toString(),
    liters: liters,
    cost: costEur.toFixed(2),
    full: state.full,
    fuelType: state.fuelType || 'Unspecified',
    notes: state.notes || '',
    lat: state.lat,
    lng: state.lng
  };

  try {
    await saveFillupDb(fillup);
    showToast('Fill-up saved', 'success');
    navigate('home'); // back to the dashboard, not stuck on this page
  } catch (err) {
    console.error(err);
    showToast('Failed to save', 'error');
  }
}

export function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
