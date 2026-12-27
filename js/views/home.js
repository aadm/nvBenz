// nvBenz — Home view

import { getVehicles, getFillups, getSetting, setSetting, setActiveVehicleId, getVehicleWithMostRecentFillup } from '../db.js';
import { getStats, formatConsumption, consumptionLabel, formatDistance, formatVolume, formatCost, closingIntervals } from '../model.js';
import { iconForKind, iconChevronRight, iconCheck, iconDarkMode, iconLightMode } from '../icons.js';

let statsChart = null;
let chartFullRange = false; // home chart: false = last 6 months of activity, true = full lifecycle

export async function renderHome() {
  const container = document.getElementById('view-home');
  const vehicles = await getVehicles();

  if (!vehicles || vehicles.length === 0) {
    container.innerHTML = `
      <div class="header" style="position:static; border-bottom:none; margin-bottom:24px; padding-top:0;">
        <h1>nvBenz</h1>
      </div>
      <div class="empty">
        <span class="illustration">${iconForKind('car', 56)}</span>
        <p>No vehicles yet.</p>
        <p style="font-size:13px; margin-top:8px">Add your first vehicle in <b>Vehicles</b>, then log a fill-up.</p>
      </div>
    `;
    return;
  }

  // Determine active vehicle: stored preference, or most recent fillup, or first
  let activeId = await getSetting('activeVehicleId', null);
  let activeVehicle = vehicles.find((v) => String(v.id) === String(activeId));
  if (!activeVehicle) {
    activeVehicle = await getVehicleWithMostRecentFillup();
    if (activeVehicle) {
      activeId = activeVehicle.id;
      await setActiveVehicleId(activeId);
    }
  }
  if (!activeVehicle) activeVehicle = vehicles[0];

  const units = await getSetting('units', 'metric');
  const consumptionMode = await getSetting('consumptionMode', 'km/l');
  const currency = await getSetting('currency', 'EUR');

  const stats = await getStats(activeVehicle.id);

  const modeLabel = consumptionMode === 'l/100km' ? 'l/100km' : 'km/l';

  const html = `
    <div class="header" style="position:static; border-bottom:none; margin-bottom:20px; padding-top:0;">
      <div class="header-row" style="align-items:center; gap:10px;">
        <button class="vehicle-switcher" id="vehicle-switcher-btn" type="button" style="flex:1;">
          <span class="vehicle-switcher-icon">${iconForKind(activeVehicle.kind, 22)}</span>
          <span class="vehicle-switcher-text">
            <span class="vehicle-switcher-name">${escapeHtml(activeVehicle.name)}</span>
          </span>
          <span class="vehicle-switcher-chevron">${iconChevronRight(18)}</span>
        </button>
        <button class="icon-btn" id="theme-toggle-btn" title="Toggle theme"></button>
      </div>
    </div>

    <div class="card-grid">
      <div class="card">
        <div class="label">Avg consumption</div>
        <div class="value">${formatConsumption(stats.avgConsumptionKmL, consumptionMode)}</div>
        <div class="sub">${modeLabel} &bull; ${stats.totalFillups} fill-ups</div>
      </div>
      <div class="card">
        <div class="label">Total costs</div>
        <div class="value">${formatCost(Math.ceil(stats.totalCost), currency, 0)}</div>
        <div class="sub">${Math.ceil(stats.totalLiters)} l total</div>
      </div>
      <div class="card">
        <div class="label">Distance</div>
        <div class="value">${formatDistance(stats.distance, units)}</div>
      </div>
      <div class="card">
        <div class="label">Cost / km</div>
        <div class="value">${formatCost(stats.costPerKm, currency)}</div>
      </div>
    </div>

    <div class="section-title">Consumption &amp; costs</div>
    <div class="chart-toggle" id="chart-range-label">Last 6 months — tap chart for full history</div>
    <div class="chart-wrap" style="min-height:120px; padding:12px; cursor:pointer;" id="home-chart-wrap">
      <canvas id="home-consumption-chart" height="100"></canvas>
    </div>

    <div class="section-title">Recent fill-ups</div>
    <div id="home-recent-list" class="list"></div>
    <div style="margin-top:8px">
      <button class="btn-secondary" id="btn-view-all" style="width:100%">View All</button>
    </div>
  `;

  container.innerHTML = html;

  document.getElementById('vehicle-switcher-btn').addEventListener('click', () => openVehiclePickerModal(vehicles, activeVehicle.id));

  // Theme toggle: sun/moon icon, flips dark/light, persists, re-renders charts
  const themeBtn = document.getElementById('theme-toggle-btn');
  const currentTheme = await getSetting('theme', 'dark');
  themeBtn.innerHTML = currentTheme === 'dark' ? iconDarkMode(22) : iconLightMode(22);
  themeBtn.addEventListener('click', async () => {
    const newTheme = (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', newTheme);
    await setSetting('theme', newTheme);
    renderHome(); // re-render so charts pick up the new colors
  });
  document.getElementById('btn-view-all').addEventListener('click', () => {
    // Show #view-more directly WITHOUT calling router's navigate('more')
    // because navigate('more') triggers renderMore() which would overwrite
    // the fillup list we're about to render.
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    const moreView = document.getElementById('view-more');
    moreView.classList.remove('hidden');
    // Update nav active state
    document.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.dataset.view === 'more');
    });
    // Now render the fillup list into #view-more
    import('./fillup-list.js').then((m) => m.renderFillupList(activeVehicle.id));
  });

  // Render recent fill-ups (last 5), most recent first — same row format
  // as the View All list; tap a row to edit it in place
  const allFillups = await getFillups(activeVehicle.id);
  const sortedFillups = [...allFillups].sort((a, b) => new Date(b.date) - new Date(a.date));
  const recent = sortedFillups.slice(0, 5);
  // Full tanks close an interval and carry its avg consumption; partials
  // accumulate into the open interval and show nothing until then.
  const intervalByClosingId = closingIntervals(allFillups);
  const consLabelFor = (f) => {
    const isFull = f.full === true || f.full === 1 || f.full === '1';
    if (!isFull) return '';
    const iv = intervalByClosingId.get(String(f.id));
    if (!iv || !(iv.consumption > 0)) return '';
    return ` &bull; ${formatConsumption(iv.consumption, consumptionMode)} ${modeLabel}`;
  };
  // Price per liter derived per row (cost / liters), EUR storage currency
  const pricePerLiterFor = (f, cur) => {
    const l = parseFloat(f.liters);
    if (!l || l <= 0) return ' | —';
    return ` | ${formatCost(parseFloat(f.cost) / l, cur)}/l`;
  };
  const listEl = document.getElementById('home-recent-list');
  if (recent.length === 0) {
    listEl.innerHTML = '<div class="list-row"><div class="main"><div class="title">No fill-ups yet</div><div class="subtitle">Log your first refueling</div></div></div>';
  } else {
    listEl.innerHTML = recent.map((f) => `
      <div class="list-row fillup-row" data-id="${f.id}">
        <div class="main">
          <div class="title">${escapeHtml(f.date.slice(0, 10).replace(/-/g, '/'))} &bull; <span class="row-odo">${escapeHtml(f.odo)} km</span></div>
          <div class="subtitle">${formatVolume(parseFloat(f.liters), units)} &bull; ${formatCost(parseFloat(f.cost), currency)}${pricePerLiterFor(f, currency)}${consLabelFor(f)} &bull; ${f.full ? 'Full' : 'Partial'}${f.fuelType ? ' &bull; ' + escapeHtml(f.fuelType) : ''}</div>
        </div>
        <div class="trailing">${iconChevronRight(16)}</div>
      </div>
    `).join('');

    // Tap a row to open the same edit modal used in View All
    listEl.querySelectorAll('.fillup-row').forEach((row) => {
      row.addEventListener('click', () => {
        const id = parseInt(row.dataset.id, 10);
        import('./fillup-list.js').then((m) => m.openFillupEditModal(id, () => renderHome()));
      });
    });
  }

  // Draw dual-axis consumption+cost chart. Default view: the last 6 months
  // OF ACTIVITY — anchored to the vehicle's last recorded fill-up, not to
  // today, so retired vehicles still show their final period. Tapping the
  // chart toggles to the vehicle's entire lifecycle. Y-ranges always come
  // from the FULL history so limits are stable across the whole life.
  const rangeLabel = document.getElementById('chart-range-label');
  const chartWrap = document.getElementById('home-chart-wrap');

  const drawHomeChart = () => {
    setTimeout(() => {
      if (statsChart) { statsChart.destroy(); statsChart = null; }
      import('../charts.js').then((c) => {
        const plotData = chartFullRange
          ? stats.consumptionOverTime
          : lastActivityWindow(stats.consumptionOverTime, 6);
        statsChart = c.consumptionPriceChart('home-consumption-chart', plotData, consumptionMode, {
          rangeData: stats.consumptionOverTime
        });
      });
    }, 50);
  };

  if (rangeLabel) {
    rangeLabel.textContent = chartFullRange
      ? 'Full history — tap chart for last 6 months'
      : 'Last 6 months — tap chart for full history';
  }
  if (chartWrap) {
    chartWrap.addEventListener('click', () => {
      chartFullRange = !chartFullRange;
      if (rangeLabel) {
        rangeLabel.textContent = chartFullRange
          ? 'Full history — tap chart for last 6 months'
          : 'Last 6 months — tap chart for full history';
      }
      drawHomeChart();
    });
  }
  drawHomeChart();
}

// Return the intervals from the 6 months preceding the vehicle's LAST
// recorded activity — for a current car that is roughly the last 6 months
// from today; for a retired vehicle it shows its final period of use.
function lastActivityWindow(intervals, months = 6) {
  if (!intervals || intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => new Date(a.date) - new Date(b.date));
  const lastDate = new Date(sorted[sorted.length - 1].date);
  const start = new Date(lastDate);
  start.setMonth(start.getMonth() - months);
  const win = sorted.filter((i) => new Date(i.date) >= start);
  // Sparse window (a line needs 2+ points): fall back to the last 6 intervals
  return win.length >= 2 ? win : sorted.slice(-6);
}

function openVehiclePickerModal(vehicles, activeId) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.onclick = (e) => { if (e.target === modal) document.body.removeChild(modal); };

  const itemsHtml = vehicles.map((v) => {
    const isActive = String(v.id) === String(activeId);
    return `
      <div class="picker-row ${isActive ? 'is-active' : ''}" data-id="${v.id}">
        <span class="picker-row-icon">${iconForKind(v.kind, 24)}</span>
        <span class="picker-row-text">
          <span class="picker-row-name">${escapeHtml(v.name)}</span>
        </span>
        ${isActive ? `<span class="picker-row-check">${iconCheck(18)}</span>` : ''}
      </div>
    `;
  }).join('');

  modal.innerHTML = `
    <div class="modal picker-modal">
      <h2>Select vehicle</h2>
      <div class="picker-list">${itemsHtml}</div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.querySelectorAll('.picker-row').forEach((row) => {
    row.addEventListener('click', async () => {
      await setActiveVehicleId(row.dataset.id);
      document.body.removeChild(modal);
      renderHome();
    });
  });
}

export function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
