// nvBenz charts — Chart.js v2 (vendored for offline use)

let activeCharts = {};

function getTheme() {
  return document.documentElement.getAttribute('data-theme') || 'dark';
}
function textColor() {
  return getTheme() === 'light' ? '#0f172a' : '#f1f5f9';
}
function consumptionColor() {
  return getTheme() === 'light' ? '#2563eb' : '#60a5fa';
}
function costColor() {
  return textColor();
}
function priceGreenColor() {
  return getTheme() === 'light' ? '#16a34a' : '#4ade80';
}

export function destroyChart(key) {
  if (activeCharts[key]) {
    activeCharts[key].destroy();
    activeCharts[key] = null;
  }
}

// Format date label as "Mon-YY" (e.g., "Dec-26", "Mar-24")
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function formatDateLabel(dateStr) {
  const d = new Date(dateStr);
  return MONTHS[d.getMonth()] + '-' + String(d.getFullYear()).slice(2);
}

// Round to the nearest clean number based on magnitude
function roundToClean(value) {
  const abs = Math.abs(value);
  if (abs < 1) return Math.round(value * 10) / 10;
  if (abs < 5) return Math.round(value * 2) / 2;
  if (abs < 50) return Math.round(value / 5) * 5;
  if (abs < 100) return Math.round(value / 10) * 10;
  if (abs < 1000) return Math.round(value / 25) * 25;
  return Math.round(value / 100) * 100;
}

// Compute clean min/max with buffer, stepSize for exactly 3 ticks
function cleanAxisRange(arr, bufferPct = 0.15) {
  if (!arr || arr.length === 0) return { min: 0, max: 1, step: 0.5 };
  const dataMin = Math.min(...arr);
  const dataMax = Math.max(...arr);
  if (dataMin === dataMax) {
    const v = dataMax;
    const rMin = roundToClean(v * 0.8);
    const rMax = roundToClean(v * 1.2) || 1;
    return { min: rMin, max: rMax, step: (rMax - rMin) / 2 };
  }
  const range = dataMax - dataMin;
  const buf = range * bufferPct;
  let min = roundToClean(Math.max(0, dataMin - buf));
  let max = roundToClean(dataMax + buf);
  if (min > dataMin) min = roundToClean(dataMin - buf * 1.5);
  if (max < dataMax) max = roundToClean(dataMax + buf * 1.5);
  return { min, max, step: (max - min) / 2 };
}

// Adaptive axis range from the data with a GENEROUS buffer — the plotted
// lines never touch the extremes. Ranges are computed from the vehicle's
// FULL history (callers pass rangeData) so limits cover the entire
// operational life (e.g. much cheaper fuel years ago, a motorbike with
// higher km/l) instead of hard-coded values that clip outliers.
// Limits are floored/ceiled to clean steps by magnitude.
function niceStepFor(abs) {
  if (abs < 1) return 0.1;
  if (abs < 5) return 0.25;
  if (abs < 20) return 0.5;
  if (abs < 100) return 2;
  if (abs < 1000) return 10;
  return 100;
}
function adaptiveRange(values, bufferPct = 0.3, clampZero = false) {
  if (!values || values.length === 0) return { min: 0, max: 1 };
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    const pad = Math.abs(max || 1) * 0.3;
    min -= pad;
    max += pad;
  } else {
    const buf = (max - min) * bufferPct;
    min -= buf;
    max += buf;
  }
  if (clampZero && min < 0) min = 0;
  const sMin = niceStepFor(Math.abs(min));
  const sMax = niceStepFor(Math.abs(max));
  min = Math.floor(min / sMin) * sMin;
  max = Math.ceil(max / sMax) * sMax;
  if (min === max) max = min + sMax;
  return { min, max };
}

// Hard floors for consumption axes. Buffer math on sparse or wide-spread
// history can otherwise produce unrealistic limits (negative km/l, or a
// bottom limit near 0 that no real vehicle matches). 3 km/l (cars/motorbikes)
// and 2.5 l/100km are far below anything real but close enough to keep the
// buffer generous. Applies to the axis MIN only — the lower end of the scale
// (bottom in km/l mode, top in reversed l/100km mode).
const CONS_MIN_KML = 3;
const CONS_MIN_L100 = 2.5;
function clampConsumptionMin(range, mode) {
  const floor = mode === 'l/100km' ? CONS_MIN_L100 : CONS_MIN_KML;
  if (range.min < floor) range.min = floor;
  // Safety: floor must never swallow the whole axis
  if (range.min >= range.max) range.min = Math.max(floor, range.max - 1);
  return range;
}

// Force exactly 3 ticks at min / mid / max on any scale
function threeTicksFor(min, max) {
  return function (scale) {
    scale.ticks = [min, (min + max) / 2, max];
    return scale.ticks;
  };
}

// Consumption label: unit-aware, integers when whole, 1 decimal otherwise
function consumptionTickLabel(v, mode) {
  const unit = mode === 'l/100km' ? ' l/100km' : ' km/l';
  const n = Math.abs(v % 1) < 0.001 ? Math.round(v) : +v.toFixed(1);
  return n + unit;
}

// X-axis callback: show only 3 labels (first, middle, last)
function threeXCallback(value, index, values) {
  if (!values || values.length <= 3) return value;
  const total = values.length;
  const mid = Math.floor((total - 1) / 2);
  if (index === 0 || index === mid || index === total - 1) return value;
  return '';
}

/* Home chart: consumption (right y) + TOTAL COST (left y).
   Both axes ADAPT to the vehicle's data with a generous buffer so the
   lines never touch the extremes — ranges are computed from opts.rangeData
   (the FULL history) when provided, covering the vehicle's entire life.
   Exactly 3 ticks at min/mid/max on both axes.
   l/100km mode reverses the consumption axis (lower = better at top). */
export function consumptionPriceChart(canvasId, data, mode, opts = {}) {
  destroyChart(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || !data.length) return null;

  const labels = data.map((d) => formatDateLabel(d.date));
  const consValues = mode === 'l/100km' ? data.map((d) => d.l100) : data.map((d) => d.kmL);
  const costValues = data.map((d) => d.cost);

  // Full-history values for range computation (falls back to plotted data)
  const rd = opts.rangeData || data;
  const consRangeData = mode === 'l/100km' ? rd.map((d) => d.l100) : rd.map((d) => d.kmL);
  const consRange = clampConsumptionMin(adaptiveRange(consRangeData, 0.3), mode);
  const costRange = adaptiveRange(rd.map((d) => d.cost), 0.25, true);

  const consTicks = threeTicksFor(consRange.min, consRange.max);
  const costTicks = threeTicksFor(costRange.min, costRange.max);

  activeCharts[canvasId] = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Total cost (€)',
          data: costValues,
          yAxisID: 'y-cost',
          borderColor: costColor(),
          backgroundColor: 'transparent',
          borderWidth: 3,
          pointRadius: data.length < 3 ? 4 : 0,
          pointHoverRadius: 0,
          fill: false,
          tension: 0.3
        },
        {
          label: mode === 'l/100km' ? 'Consumption (l/100 km)' : 'Consumption (km/l)',
          data: consValues,
          yAxisID: 'y-consumption',
          borderColor: consumptionColor(),
          backgroundColor: 'transparent',
          borderWidth: 3,
          pointRadius: data.length < 3 ? 4 : 0,
          pointHoverRadius: 0,
          fill: false,
          tension: 0.3
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      legend: { display: false },
      title: { display: false },
      scales: {
        xAxes: [{
          ticks: {
            fontColor: textColor(),
            fontSize: 11,
            autoSkip: false,
            maxRotation: 0,
            minRotation: 0,
            callback: threeXCallback
          },
          gridLines: { display: false, drawBorder: false }
        }],
        yAxes: [
          {
            id: 'y-cost',
            position: 'left',
            afterBuildTicks: costTicks,
            ticks: {
              fontColor: costColor(),
              fontSize: 11,
              min: costRange.min,
              max: costRange.max,
              callback: (v) => '€' + Math.round(v)
            },
            gridLines: { display: false, drawBorder: false, drawOnChartArea: false }
          },
          {
            id: 'y-consumption',
            position: 'right',
            reverse: mode === 'l/100km',
            afterBuildTicks: consTicks,
            ticks: {
              fontColor: consumptionColor(),
              fontSize: 11,
              min: consRange.min,
              max: consRange.max,
              callback: (v) => consumptionTickLabel(v, mode)
            },
            gridLines: { display: false, drawBorder: false, drawOnChartArea: false }
          }
        ]
      }
    }
  });
  return activeCharts[canvasId];
}

/* Stats: consumption chart — adaptive range with generous buffer,
   computed from opts.rangeData (full history) when provided.
   l/100km reverses the axis so lower = better sits at the top. */
export function consumptionChart(canvasId, data, mode, opts = {}) {
  destroyChart(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || !data.length) return null;

  const labels = data.map((d) => formatDateLabel(d.date));
  const values = mode === 'l/100km' ? data.map((d) => d.l100) : data.map((d) => d.kmL);
  const showPoints = opts.showPoints || false;

  const rd = opts.rangeData || data;
  const rangeData = mode === 'l/100km' ? rd.map((d) => d.l100) : rd.map((d) => d.kmL);
  const range = clampConsumptionMin(adaptiveRange(rangeData, 0.3), mode);

  activeCharts[canvasId] = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: mode === 'l/100km' ? 'Consumption (l/100 km)' : 'Consumption (km/l)',
        data: values,
        borderColor: consumptionColor(),
        backgroundColor: 'transparent',
        borderWidth: 3,
        pointRadius: showPoints ? 5 : 0,
        pointHoverRadius: showPoints ? 7 : 0,
        pointBackgroundColor: consumptionColor(),
        pointBorderColor: consumptionColor(),
        fill: false,
        tension: 0.3
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      legend: { display: false },
      title: { display: false },
      scales: {
        xAxes: [{
          ticks: {
            fontColor: textColor(),
            fontSize: 11,
            autoSkip: false,
            maxRotation: 0,
            minRotation: 0,
            callback: threeXCallback
          },
          gridLines: { display: false, drawBorder: false }
        }],
        yAxes: [{
          reverse: mode === 'l/100km',
          afterBuildTicks: threeTicksFor(range.min, range.max),
          ticks: {
            fontColor: consumptionColor(),
            fontSize: 11,
            min: range.min,
            max: range.max,
            callback: (v) => consumptionTickLabel(v, mode)
          },
          gridLines: { display: false, drawBorder: false }
        }]
      }
    }
  });
  return activeCharts[canvasId];
}

/* Stats: price per liter — green, adaptive range with a generous buffer
   (full history via opts.rangeData covers years of cheaper fuel), clamped
   at zero. Dots for short periods. */
export function priceChart(canvasId, data, opts = {}) {
  destroyChart(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx || !data.length) return null;

  const labels = data.map((d) => formatDateLabel(d.date));
  const values = data.map((d) => {
    const liters = d.liters > 0 ? d.liters : 1;
    return parseFloat((d.cost / liters).toFixed(2));
  });

  const showPoints = opts.showPoints || false;
  const rd = opts.rangeData || data;
  const rangeData = rd.map((d) => {
    const liters = d.liters > 0 ? d.liters : 1;
    return parseFloat((d.cost / liters).toFixed(2));
  });
  const range = adaptiveRange(rangeData, 0.35, true);

  activeCharts[canvasId] = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Price per liter (€/l)',
        data: values,
        borderColor: priceGreenColor(),
        backgroundColor: 'transparent',
        borderWidth: 3,
        pointRadius: showPoints ? 5 : 0,
        pointHoverRadius: showPoints ? 7 : 0,
        pointBackgroundColor: priceGreenColor(),
        pointBorderColor: priceGreenColor(),
        fill: false,
        tension: 0.3
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      legend: { display: false },
      title: { display: false },
      scales: {
        xAxes: [{
          ticks: {
            fontColor: textColor(),
            fontSize: 11,
            autoSkip: false,
            maxRotation: 0,
            minRotation: 0,
            callback: threeXCallback
          },
          gridLines: { display: false, drawBorder: false }
        }],
        yAxes: [{
          afterBuildTicks: threeTicksFor(range.min, range.max),
          ticks: {
            fontColor: priceGreenColor(),
            fontSize: 11,
            min: range.min,
            max: range.max,
            callback: (v) => '€' + (v % 1 === 0 ? v.toFixed(0) : v.toFixed(2))
          },
          gridLines: { display: false, drawBorder: false }
        }]
      }
    }
  });
  return activeCharts[canvasId];
}

/* Stats: monthly cost & liters — BAR chart, solid colors, adjacent pairs,
   y-ticks show only mid and top (0 label hidden) */
export function monthlyChart(canvasId, monthly) {
  destroyChart(canvasId);
  const ctx = document.getElementById(canvasId);
  if (!ctx) return null;

  const keys = Object.keys(monthly).sort().slice(-12);
  const labels = keys.map((k) => {
    const [y, m] = k.split('-');
    return MONTHS[parseInt(m)-1] + '-' + y.slice(2);
  });
  const costData = keys.map((k) => monthly[k].cost);
  const literData = keys.map((k) => monthly[k].liters);

  const costMax = Math.max(...costData, 1);
  const literMax = Math.max(...literData, 1);
  const costTop = roundToClean(costMax * 1.1);
  const literTop = roundToClean(literMax * 1.1);

  activeCharts[canvasId] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Cost (€)',
          data: costData,
          yAxisID: 'y-cost',
          backgroundColor: costColor() + 'CC',
          borderWidth: 0,
          barPercentage: 1.0,
          categoryPercentage: 0.7
        },
        {
          label: 'Liters',
          data: literData,
          yAxisID: 'y-liters',
          backgroundColor: consumptionColor() + 'CC',
          borderWidth: 0,
          barPercentage: 1.0,
          categoryPercentage: 0.7
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      legend: { display: false },
      title: { display: false },
      scales: {
        xAxes: [{
          ticks: {
            fontColor: textColor(),
            fontSize: 10,
            autoSkip: false,
            maxRotation: 0,
            minRotation: 0,
            callback: threeXCallback
          },
          gridLines: { display: false, drawBorder: false }
        }],
        yAxes: [
          {
            id: 'y-cost',
            position: 'left',
            ticks: {
              fontColor: costColor(),
              fontSize: 10,
              min: 0,
              max: costTop,
              stepSize: costTop / 2,
              // Hide the 0 label — only mid and top are shown
              callback: (v) => v === 0 ? '' : '€' + Math.round(v)
            },
            gridLines: { display: false, drawBorder: false, drawOnChartArea: false }
          },
          {
            id: 'y-liters',
            position: 'right',
            ticks: {
              fontColor: consumptionColor(),
              fontSize: 10,
              min: 0,
              max: literTop,
              stepSize: literTop / 2,
              // Hide the 0 label — only mid and top are shown
              callback: (v) => v === 0 ? '' : Math.round(v) + ' l'
            },
            gridLines: { display: false, drawBorder: false, drawOnChartArea: false }
          }
        ]
      }
    }
  });
  return activeCharts[canvasId];
}
