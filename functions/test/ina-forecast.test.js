const test = require('node:test');
const assert = require('node:assert/strict');
const { forecastUrl, parseCentralForecast, dailyCentralForecast } = require('../ina-forecast.mjs');
const fixture = require('./fixtures/ina-central-forecast.json');

test('solicita el día de Argentina incluso si ya cambió el día UTC', () => {
  const { searchParams } = new URL(forecastUrl(new Date('2027-01-01T02:00:00Z')));
  assert.equal(searchParams.get('timestart'), '2026-12-31');
  assert.equal(searchParams.get('timeend'), '2027-01-05');
  assert.equal(searchParams.get('cal_id'), '432');
});

test('usa la curva central de la corrida 1254990 y separa el pico que cruza la medianoche argentina', () => {
  const { rows, issuedAt } = parseCentralForecast(fixture);
  assert.equal(issuedAt, '2026-11-30T06:00:00.000Z');
  assert.equal(rows.length, 5);
  const days = dailyCentralForecast(rows, new Date('2026-11-30T19:00:00Z'));
  assert.deepEqual(days, [
    { date: '2026-12-03T02:00:00.000Z', value: 3.30562, min: 3.13019 },
    { date: '2026-12-03T04:00:00.000Z', value: 3.56217, min: 3.46076 },
  ]);
});

test('omite otras calibraciones, series, bandas y puntos sin hora inequívoca o altura', () => {
  const actual = fixture[0];
  const main = actual.corrida.series.find(s => s.qualifier === 'main');
  const malformed = { ...main, pronosticos: [
    { timestart: '2026-12-03T01:00:00', valor: 8 },
    { timestart: '2026-12-03T01:00:00Z', valor: null },
    { timestart: '2026-12-03T01:00:00-03:00', valor: 0 },
  ] };
  const distractors = [{ ...main, series_id: 52 }, ...actual.corrida.series.filter(s => s.qualifier !== 'main')];
  const payload = [{ ...actual, id: 1 }, { ...actual, corrida: { ...actual.corrida, series: distractors } }];
  assert.deepEqual(parseCentralForecast(payload).rows, []);
  payload[1].corrida.series.push(malformed);
  assert.deepEqual(parseCentralForecast(payload).rows, [{ date: '2026-12-03T04:00:00.000Z', value: 0 }]);
});

test('descarta fechas fuera de los próximos cinco días locales y muestra la primera hora en un empate', () => {
  const rows = [
    { date: '2026-12-02T03:59:00Z', value: 1.5 },
    { date: '2026-12-02T03:00:00Z', value: 1.5 },
    { date: '2026-12-02T02:59:00Z', value: 9 },
    { date: '2026-12-07T03:00:00Z', value: 8 },
  ];
  assert.deepEqual(dailyCentralForecast(rows, new Date('2026-12-03T00:00:00Z')), [
    { date: '2026-12-02T03:00:00.000Z', value: 1.5, min: 1.5 },
  ]);
});
