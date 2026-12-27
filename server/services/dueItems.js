/**
 * What's due: one place that decides, for every service interval on a
 * vehicle, how far away the next service is and whether it is overdue.
 *
 * The Maintenance page, the email and webhook reminders, the dashboard, the
 * service forecast, and the Home Assistant summary all read from here, so
 * they can never disagree about what needs doing.
 *
 * Distances are in the owner's units (miles or kilometers, as stored); the
 * field names say "miles" only because the columns do.
 */
const { getDb } = require('../db');
const { getUnits, dueSoonFloor } = require('./units');
const { localDate, addMonths, daysBetween } = require('../lib/dates');

// Within this many days of a time-based due date, a service is "due soon".
const DUE_SOON_DAYS = 30;
// Within this share of the mileage interval (but never less than
// dueSoonFloor), a service is "due soon".
const DUE_SOON_SHARE = 0.1;

const RANK = { overdue: 0, due_soon: 1, ok: 2, unknown: 3 };

/**
 * Service intervals with the most recent matching service. last_date and
 * last_mileage come from the same maintenance record: a MAX(date)/MAX(mileage)
 * pair could mix one row's date with another row's mileage.
 */
function intervalsWithLastService(db, vehicleId) {
  return db.prepare(`
    SELECT si.*,
      (SELECT ml.date_performed FROM maintenance_log ml
         WHERE ml.user_vehicle_id = si.user_vehicle_id
           AND ml.service_type = si.service_type
         ORDER BY ml.date_performed DESC, ml.id DESC
         LIMIT 1) as last_date,
      (SELECT ml.mileage FROM maintenance_log ml
         WHERE ml.user_vehicle_id = si.user_vehicle_id
           AND ml.service_type = si.service_type
         ORDER BY ml.date_performed DESC, ml.id DESC
         LIMIT 1) as last_mileage
    FROM service_intervals si
    WHERE si.user_vehicle_id = ?
    ORDER BY si.is_factory DESC, si.service_type ASC
  `).all(vehicleId);
}

const worse = (a, b) => (a == null ? b : b == null ? a : RANK[a] <= RANK[b] ? a : b);

/**
 * Due status of one interval.
 *
 * - status: 'overdue' | 'due_soon' | 'ok', or 'unknown' when the service has
 *   never been logged (or the vehicle has no mileage to compare against)
 * - miles_left / due_at_mileage: from the mileage interval, when there is one
 * - days_left / due_date: from the time interval, when there is one
 * - basis: which of the two decides the status ('mileage' or 'time'). The
 *   worse status wins; on a tie, whichever comes first at the vehicle's usual
 *   pace (milesPerDay), or time when the pace isn't known.
 */
const round1 = (n) => Math.round(n * 10) / 10;

function dueStatus(interval, currentMileage, { today = localDate(), units = getUnits(), milesPerDay = null } = {}) {
  const out = {
    status: 'unknown', basis: null,
    miles_left: null, due_at_mileage: null, mileage_status: null,
    days_left: null, due_date: null, time_status: null,
  };

  if (interval.interval_miles && interval.last_mileage != null && currentMileage != null) {
    // Rounded to 0.1: after a units switch the stored values carry float
    // noise (498.8999999999942) that would reach Home Assistant as-is.
    out.due_at_mileage = round1(interval.last_mileage + interval.interval_miles);
    out.miles_left = round1(out.due_at_mileage - currentMileage);
    const soon = Math.max(interval.interval_miles * DUE_SOON_SHARE, dueSoonFloor(units));
    out.mileage_status = out.miles_left <= 0 ? 'overdue' : out.miles_left <= soon ? 'due_soon' : 'ok';
  }

  if (interval.interval_months && interval.last_date) {
    out.due_date = addMonths(interval.last_date, interval.interval_months);
    out.days_left = out.due_date ? daysBetween(today, out.due_date) : null;
    if (out.days_left != null) {
      out.time_status = out.days_left <= 0 ? 'overdue' : out.days_left <= DUE_SOON_DAYS ? 'due_soon' : 'ok';
    }
  }

  const status = worse(out.mileage_status, out.time_status);
  if (!status) return out;
  out.status = status;
  if (out.mileage_status && out.time_status && out.mileage_status === out.time_status) {
    const mileageDays = out.miles_left <= 0 ? 0 : milesPerDay > 0 ? out.miles_left / milesPerDay : null;
    out.basis = mileageDays != null && mileageDays < out.days_left ? 'mileage' : 'time';
  } else {
    out.basis = status === out.mileage_status ? 'mileage' : 'time';
  }
  return out;
}

/**
 * Every interval on a vehicle with its due status, in the order the
 * Maintenance page lists them (factory first, then by name).
 * `currentMileage` defaults to the vehicle's stored mileage.
 */
function dueItems(db = getDb(), vehicleId, opts = {}) {
  let currentMileage = opts.currentMileage;
  if (currentMileage === undefined) {
    currentMileage = db.prepare('SELECT current_mileage FROM user_vehicles WHERE id = ?').get(vehicleId)?.current_mileage ?? null;
  }
  const ctx = { today: opts.today || localDate(), units: opts.units || getUnits(), milesPerDay: opts.milesPerDay ?? null };
  return intervalsWithLastService(db, vehicleId).map(iv => ({ ...iv, ...dueStatus(iv, currentMileage, ctx) }));
}

/**
 * The item that needs attention first: worst status, then whichever comes up
 * soonest. Mileage is turned into days at the vehicle's usual pace when it is
 * known; without a pace, a mileage-only item sorts after the dated ones.
 * Returns null when nothing has a known status.
 */
function nextDue(items, { milesPerDay = null } = {}) {
  const soonestDays = (it) => {
    const c = [];
    if (it.days_left != null) c.push(it.days_left);
    if (it.miles_left != null) {
      if (it.miles_left <= 0) c.push(0);
      else if (milesPerDay > 0) c.push(it.miles_left / milesPerDay);
    }
    return c.length ? Math.min(...c) : Infinity;
  };
  const known = items.filter(it => it.status !== 'unknown');
  known.sort((a, b) => (RANK[a.status] - RANK[b.status]) || (soonestDays(a) - soonestDays(b))
    || ((a.miles_left ?? Infinity) - (b.miles_left ?? Infinity)) || a.service_type.localeCompare(b.service_type));
  return known[0] || null;
}

module.exports = { dueItems, dueStatus, nextDue, intervalsWithLastService, DUE_SOON_DAYS };
