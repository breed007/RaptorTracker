/**
 * Readings and status for Home Assistant (or anything else holding an API
 * token).
 *
 * Readings pushed in are advisory. The owner's own records always win: a
 * reading lower than what the truck already shows, or one that fails the
 * usual odometer checks, is ignored and the caller is told why. A sensor that
 * reports every few minutes keeps one row per vehicle per day, updated in
 * place, so the odometer log doesn't fill with near-duplicates.
 */
const { getUnits, factor } = require('./units');
const { highestReading, checkReading, refreshCurrentMileage } = require('./odometer');
const { dueItems, nextDue } = require('./dueItems');
const { gatherReminders } = require('./reminders');
const { mileageTrend, usageRate } = require('./mileageStats');
const { localDate } = require('../lib/dates');

const MAX_ODOMETER = 2000000;
const SOURCE_MAX = 40;

// mileage_log gains where a reading came from (NULL for one typed in the app)
// and the fuel level reported with it, as a percent. Safe to run twice.
function ensureColumns(db) {
  const cols = db.prepare('PRAGMA table_info(mileage_log)').all().map(c => c.name);
  if (!cols.includes('source')) db.prepare('ALTER TABLE mileage_log ADD COLUMN source TEXT').run();
  if (!cols.includes('fuel_level')) db.prepare('ALTER TABLE mileage_log ADD COLUMN fuel_level REAL').run();
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Find a vehicle by id, nickname, or VIN. With no reference, the only vehicle
 * (ignoring the sample truck) is the answer. Throws with a status otherwise.
 */
function resolveVehicle(db, ref) {
  const all = db.prepare('SELECT id, nickname, vin, current_mileage, confirmed_recalls, is_sample FROM user_vehicles ORDER BY id').all();
  const names = (list) => list.map(v => `${v.nickname} (id ${v.id})`).join(', ');
  const text = ref == null ? '' : String(ref).trim();
  if (!text) {
    const real = all.filter(v => !v.is_sample);
    if (all.length === 1) return all[0];
    if (real.length === 1) return real[0];
    if (!all.length) throw Object.assign(new Error('There are no vehicles yet.'), { status: 404 });
    throw badRequest(`More than one vehicle: say which with "vehicle" (an id, nickname, or VIN). Vehicles: ${names(real.length ? real : all)}`);
  }
  if (/^\d+$/.test(text)) {
    const byId = all.find(v => v.id === Number(text));
    if (byId) return byId;
  }
  const lower = text.toLowerCase();
  const matches = all.filter(v => (v.nickname || '').trim().toLowerCase() === lower || (v.vin || '').trim().toLowerCase() === lower);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw badRequest(`"${text}" matches more than one vehicle: ${names(matches)}. Use the id instead.`);
  throw Object.assign(new Error(`No vehicle matches "${text}".`), { status: 404 });
}

// HA reports a missing sensor as "unknown" or "unavailable". For the optional
// fuel level, treat that as not sent rather than failing the whole reading.
function optionalNumber(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  if (typeof v === 'string' && /^(unknown|unavailable|none|null)$/i.test(v.trim())) return null;
  return NaN;
}

/**
 * Record an odometer (and optional fuel level) reading.
 * Returns { status, body } for the route to send.
 */
function ingestOdometer(db, body = {}, { now = new Date() } = {}) {
  const v = resolveVehicle(db, body.vehicle);
  const units = getUnits();

  const raw = Number(body.odometer);
  if (body.odometer == null || body.odometer === '' || !Number.isFinite(raw) || raw <= 0 || raw > MAX_ODOMETER) {
    throw badRequest('"odometer" must be a positive number.');
  }
  const unit = body.unit == null || body.unit === '' ? units.distance : String(body.unit).trim().toLowerCase();
  if (unit !== 'mi' && unit !== 'km') throw badRequest('"unit" must be "mi" or "km".');
  const odometer = Math.round(raw * factor('distance', unit, units.distance));

  let fuel = optionalNumber(body.fuel_level);
  if (Number.isNaN(fuel) || (fuel != null && (fuel < 0 || fuel > 100))) throw badRequest('"fuel_level" must be a percent from 0 to 100.');
  if (fuel != null) fuel = Math.round(fuel * 10) / 10;

  const source = String(body.source ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, SOURCE_MAX) || 'api';

  let at = now;
  if (body.at != null && body.at !== '') {
    at = new Date(body.at);
    if (Number.isNaN(at.getTime())) throw badRequest('"at" must be an ISO 8601 time.');
  }
  const today = localDate(now);
  const date = localDate(at);
  if (date > today) throw badRequest('"at" is in the future.');

  const base = { vehicle_id: v.id, vehicle: v.nickname, unit: units.distance };
  const ignore = (reason, message) => ({
    status: 200,
    body: { accepted: false, reason, message, ...base, odometer, current_mileage: v.current_mileage ?? null },
  });

  return db.transaction(() => {
    const dayRow = db.prepare(
      'SELECT * FROM mileage_log WHERE user_vehicle_id = ? AND date = ? AND source IS NOT NULL ORDER BY id DESC LIMIT 1'
    ).get(v.id, date);
    const best = highestReading(db, v.id);

    if (best && odometer < best.odometer) {
      return ignore('below_current_reading',
        `${odometer} is lower than the vehicle's highest reading (${best.odometer}), so it was not recorded.`);
    }
    const sameFuel = fuel == null || (dayRow && dayRow.fuel_level === fuel);
    if (dayRow && dayRow.odometer === odometer && sameFuel) {
      return ignore('unchanged', 'Same as the reading already recorded today.');
    }
    if (!dayRow && best && best.odometer === odometer && fuel == null) {
      return ignore('unchanged', 'Same as the vehicle\'s current mileage.');
    }

    const self = dayRow ? { source: 'mileage_log', id: dayRow.id } : undefined;
    const warning = checkReading(db, v.id, { date, odometer, self });
    if (warning) {
      return ignore('implausible', `Not recorded: ${warning.replace(/\s*Saved anyway.*$/, '')}`);
    }

    const note = `Reported by ${source}`;
    let id;
    let action;
    if (dayRow) {
      db.prepare('UPDATE mileage_log SET odometer = ?, fuel_level = ?, source = ?, note = ? WHERE id = ?')
        .run(odometer, fuel ?? dayRow.fuel_level, source, note, dayRow.id);
      id = dayRow.id;
      action = 'updated';
    } else {
      id = db.prepare('INSERT INTO mileage_log (user_vehicle_id, date, odometer, note, source, fuel_level) VALUES (?, ?, ?, ?, ?, ?)')
        .run(v.id, date, odometer, note, source, fuel).lastInsertRowid;
      action = 'inserted';
    }
    const current_mileage = refreshCurrentMileage(db, v.id);
    const row = db.prepare('SELECT * FROM mileage_log WHERE id = ?').get(id);
    return {
      status: action === 'inserted' ? 201 : 200,
      body: {
        accepted: true, action, ...base,
        reading: { id: row.id, date: row.date, odometer: row.odometer, fuel_level_percent: row.fuel_level, source: row.source },
        current_mileage,
      },
    };
  })();
}

const isOil = (it) => /\boil\b/i.test(it.service_type) && !/diff|transmission|transfer|gear|axle/i.test(it.service_type);

const itemOut = (it) => ({
  id: it.id,
  service_type: it.service_type,
  status: it.status,
  basis: it.basis,
  distance_left: it.miles_left,
  days_left: it.days_left,
  due_at_mileage: it.due_at_mileage,
  due_date: it.due_date,
  last_date: it.last_date,
  last_mileage: it.last_mileage,
  interval_distance: it.interval_miles,
  interval_months: it.interval_months,
});

/**
 * One flat document per vehicle, shaped for Home Assistant's RESTful sensor:
 * the headline numbers at the top level (one sensor each via
 * json_attributes), the detail in `items`. Distances are in `unit`.
 */
function haSummary(db, ref, { now = new Date() } = {}) {
  const v = resolveVehicle(db, ref);
  const units = getUnits();
  const { milesPerDay } = usageRate(mileageTrend(db, v.id));
  const items = dueItems(db, v.id, { currentMileage: v.current_mileage ?? null, milesPerDay, units, today: localDate(now) });
  const next = nextDue(items, { milesPerDay });
  const oil = nextDue(items.filter(isOil), { milesPerDay });

  const paperwork = gatherReminders(db, { service: false, warranty: false, compliance: true, today: localDate(now) })
    .filter(r => r.vehicleId === v.id);
  const fuel = db.prepare(
    'SELECT fuel_level, date FROM mileage_log WHERE user_vehicle_id = ? AND fuel_level IS NOT NULL ORDER BY date DESC, id DESC LIMIT 1'
  ).get(v.id);
  let confirmed = [];
  try { confirmed = JSON.parse(v.confirmed_recalls || '[]'); } catch (_) { /* treat as none */ }

  return {
    vehicle_id: v.id,
    vehicle: v.nickname,
    unit: units.distance,
    current_mileage: v.current_mileage ?? null,
    fuel_level_percent: fuel ? fuel.fuel_level : null,
    fuel_level_date: fuel ? fuel.date : null,
    next_service_type: next ? next.service_type : null,
    next_service_status: next ? next.status : null,
    next_service_in_distance: next ? next.miles_left : null,
    next_service_in_days: next ? next.days_left : null,
    next_service_due_date: next ? next.due_date : null,
    next_service_due_mileage: next ? next.due_at_mileage : null,
    oil_change_status: oil ? oil.status : null,
    oil_change_in_distance: oil ? oil.miles_left : null,
    oil_change_in_days: oil ? oil.days_left : null,
    oil_change_due_date: oil ? oil.due_date : null,
    overdue_count: items.filter(i => i.status === 'overdue').length,
    due_soon_count: items.filter(i => i.status === 'due_soon').length,
    open_recalls_confirmed: Array.isArray(confirmed) ? confirmed.length : 0,
    expiring_paperwork_count: paperwork.filter(p => p.state === 'expiring').length,
    expired_paperwork_count: paperwork.filter(p => p.state === 'expired').length,
    paperwork: paperwork.map(p => ({ title: p.title, state: p.state, detail: p.detail })),
    items: items.map(itemOut),
    updated_at: now.toISOString(),
  };
}

module.exports = { ensureColumns, resolveVehicle, ingestOdometer, haSummary };
