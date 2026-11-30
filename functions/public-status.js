const { CENTRAL_FORECAST_KIND } = require('./ina-forecast.mjs');
const { compactPublicRows, filterCompactRows } = require('./public-cache');
const { classifySpeed } = require('./velocity');

function timestampIso(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function buildCachedSeries(data, days = null) {
  if (!data?.rows?.length) return null;
  return {
    rows: days ? filterCompactRows(data.rows, days) : compactPublicRows(data.rows),
    updatedAt: timestampIso(data.updatedAt),
    issuedAt: data.issuedAt ?? null,
  };
}

function buildPublicStatusPayload(velocityData, { forecast = null, histories = [], days = 7 } = {}) {
  const current = velocityData?.current;
  if (!current?.observedAt || !Number.isFinite(Number(current.currentLevel))) return null;
  const centralForecast = forecast?.kind === CENTRAL_FORECAST_KIND ? buildCachedSeries(forecast) : null;
  return {
    station: { siteCode: 52, name: 'San Fernando', river: 'Río Luján' },
    officialLevels: { alert: 3, evacuation: 3.5 },
    statistics: velocityData?.statistics ?? null,
    current: {
      ...current,
      ...(current.code === 'insufficient' ? {} : classifySpeed(current.speedMetersPerHour, velocityData?.statistics)),
    },
    calculatedAt: timestampIso(velocityData?.calculatedAt),
    updatedAt: timestampIso(velocityData?.updatedAt),
    source: 'hourly-cache',
    forecast: centralForecast?.rows.length
      ? { ...centralForecast, kind: CENTRAL_FORECAST_KIND }
      : null,
    histories: histories.map((history) => ({
      siteCode: Number(history.siteCode),
      ...buildCachedSeries(history, days),
    })).filter((history) => history.rows?.length),
  };
}

module.exports = { buildCachedSeries, buildPublicStatusPayload, timestampIso };
