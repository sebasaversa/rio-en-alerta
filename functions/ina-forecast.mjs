// Contrato de /a5/sim/calibrados para el pronóstico de altura en San Fernando.
export const CENTRAL_FORECAST_KIND = 'ina-main-v1';
const CALIBRATION_ID = 432;
const SERIES_ID = 26202;
const DAY_MS = 86400000;
const FORECAST_DAYS = 5;
const argentinaDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit',
});

function localDateKey(date) {
  const parts = Object.fromEntries(argentinaDay.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function forecastUrl(now = new Date()) {
  const end = new Date(now.getTime() + FORECAST_DAYS * DAY_MS);
  const params = new URLSearchParams({
    tipo: 'puntual',
    estacion_id: '52',
    var_id: '2',
    cal_id: String(CALIBRATION_ID),
    includeCorr: 'true',
    timestart: localDateKey(now),
    timeend: localDateKey(end),
  });
  return `https://alerta.ina.gob.ar/a5/sim/calibrados?${params}`;
}

function explicitTimestamp(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function parseCentralForecast(payload) {
  const model = Array.isArray(payload) ? payload.find(item => item?.id === CALIBRATION_ID) : null;
  const run = model?.corrida;
  const central = Array.isArray(run?.series)
    ? run.series.find(series => series?.series_id === SERIES_ID && series.qualifier === 'main')
    : null;
  const rows = [];
  if (Array.isArray(central?.pronosticos)) {
    for (const point of central.pronosticos) {
      const date = explicitTimestamp(point?.timestart);
      if (date && Number.isFinite(point.valor)) rows.push({ date, value: point.valor });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { rows, issuedAt: explicitTimestamp(run?.forecast_date) };
}

export function dailyCentralForecast(rows, now = new Date()) {
  const start = localDateKey(now);
  const end = localDateKey(new Date(now.getTime() + FORECAST_DAYS * DAY_MS));
  const byDay = new Map();
  for (const { date, value } of rows) {
    const instant = explicitTimestamp(date);
    if (!instant || !Number.isFinite(value)) continue;
    const key = localDateKey(new Date(instant));
    if (key < start || key >= end) continue;
    const day = byDay.get(key);
    if (!day) {
      byDay.set(key, { date: instant, value, min: value });
      continue;
    }
    day.min = Math.min(day.min, value);
    if (value > day.value || (value === day.value && instant < day.date)) {
      day.value = value;
      day.date = instant;
    }
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}
