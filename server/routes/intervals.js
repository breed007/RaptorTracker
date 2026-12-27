const express = require('express');
const router = express.Router();
const { getDb } = require('../db');
const { afterWrite } = require('../services/odometer');
const trash = require('../services/trash');
const { toInt } = require('../lib/parse');
const { localDate } = require('../lib/dates');
const { ensureVehicle } = require('../lib/writes');

// Ford factory service intervals by generation
function getFactoryIntervals(generation) {
  const isGen1 = generation === 'Gen 1';
  return [
    {
      service_type: 'Oil Change',
      interval_miles: isGen1 ? 7500 : 10000,
      interval_months: 12,
      notes: isGen1
        ? 'Ford recommends Motorcraft 5W-20. Change filter every oil change.'
        : 'Ford recommends Motorcraft Full Synthetic 5W-30. Change filter every oil change.',
    },
    {
      service_type: 'Tire Rotation',
      interval_miles: isGen1 ? 7500 : 10000,
      interval_months: 12,
      notes: 'Rotate and inspect tread depth and sidewall condition.',
    },
    {
      service_type: 'Air Filter (Cabin)',
      interval_miles: 20000,
      interval_months: 24,
      notes: 'Inspect more frequently if driving in dusty or off-road conditions.',
    },
    {
      service_type: 'Air Filter (Engine)',
      interval_miles: 30000,
      interval_months: 36,
      notes: 'Inspect more frequently in heavy dust or off-road use.',
    },
    {
      service_type: 'Brake Fluid',
      interval_miles: null,
      interval_months: 36,
      notes: 'Replace every 3 years regardless of mileage. Use Ford-specified DOT 4 LV.',
    },
    {
      service_type: 'Spark Plugs',
      interval_miles: 60000,
      interval_months: null,
      notes: isGen1
        ? 'Replace with Motorcraft platinum plugs.'
        : 'Replace with Motorcraft iridium plugs (SP-546 or equivalent).',
    },
    {
      service_type: 'Coolant Flush',
      interval_miles: 100000,
      interval_months: 72,
      notes: '6 years or 100,000 miles — whichever comes first. Use Motorcraft Orange Antifreeze.',
    },
    {
      service_type: 'Diff Fluid',
      interval_miles: 150000,
      interval_months: null,
      notes: 'Every 150,000 mi normal use. Every 30,000 mi if towing, off-roading, or severe duty. Change front and rear.',
    },
    {
      service_type: 'Transfer Case Fluid',
      interval_miles: 150000,
      interval_months: null,
      notes: 'Every 150,000 mi normal use. Every 60,000 mi severe duty.',
    },
    {
      service_type: 'Transmission Fluid',
      interval_miles: 150000,
      interval_months: null,
      notes: 'Every 150,000 mi normal use. Every 60,000 mi severe duty / towing. 10-speed: use Motorcraft MERCON ULV.',
    },
  ];
}

// GET /api/intervals?vehicle_id=X
// Returns intervals with last-performed data joined from maintenance_log
router.get('/', (req, res) => {
  const { vehicle_id } = req.query;
  if (!vehicle_id) return res.status(400).json({ error: 'vehicle_id required' });
  const db = getDb();

  // last_date and last_mileage must come from the SAME (latest) maintenance row.
  // A naive MAX(date)/MAX(mileage) pair can mix a date from one row with the
  // mileage from another, corrupting the due/overdue math — so use correlated
  // subqueries that both read from the single most-recent record.
  const intervals = db.prepare(`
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
  `).all(vehicle_id);

  const uv = db.prepare('SELECT current_mileage FROM user_vehicles WHERE id = ?').get(vehicle_id);
  res.json({ intervals, currentMileage: uv?.current_mileage || null });
});

// POST /api/intervals  — create a custom interval
router.post('/', (req, res) => {
  const { user_vehicle_id, service_type, interval_miles, interval_months, notes } = req.body;
  if (!user_vehicle_id || !service_type)
    return res.status(400).json({ error: 'user_vehicle_id and service_type required' });
  const db = getDb();
  if (!ensureVehicle(db, user_vehicle_id, res)) return;
  const r = db.prepare(
    'INSERT INTO service_intervals (user_vehicle_id, service_type, interval_miles, interval_months, notes, is_factory) VALUES (?, ?, ?, ?, ?, 0)'
  ).run(user_vehicle_id, service_type, interval_miles || null, interval_months || null, notes || null);
  res.json(db.prepare('SELECT * FROM service_intervals WHERE id = ?').get(r.lastInsertRowid));
});

// PUT /api/intervals/:id
router.put('/:id', (req, res) => {
  const { service_type, interval_miles, interval_months, notes } = req.body;
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM service_intervals WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Not found' });
  db.prepare(
    'UPDATE service_intervals SET service_type=?, interval_miles=?, interval_months=?, notes=? WHERE id=?'
  ).run(service_type, interval_miles || null, interval_months || null, notes || null, req.params.id);
  res.json(db.prepare('SELECT * FROM service_intervals WHERE id = ?').get(req.params.id));
});

// DELETE /api/intervals/:id
router.delete('/:id', (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, service_type FROM service_intervals WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const trashed = trash.moveToTrash(db, 'service_intervals', existing.id, { kind: 'Service interval', title: existing.service_type });
  res.json({ ok: true, trashed });
});

// POST /api/intervals/load-factory  — seeds Ford factory intervals for a vehicle
router.post('/load-factory', (req, res) => {
  const { vehicle_id } = req.body;
  if (!vehicle_id) return res.status(400).json({ error: 'vehicle_id required' });
  const db = getDb();

  const uv = db.prepare(
    'SELECT uv.id, v.generation FROM user_vehicles uv JOIN vehicles v ON v.id = uv.vehicle_id WHERE uv.id = ?'
  ).get(vehicle_id);
  if (!uv) return res.status(404).json({ error: 'Vehicle not found' });

  const factoryList = getFactoryIntervals(uv.generation);

  const ins = db.prepare(
    'INSERT INTO service_intervals (user_vehicle_id, service_type, interval_miles, interval_months, notes, is_factory) VALUES (?, ?, ?, ?, ?, 1)'
  );
  // Ford publishes these in miles. A metric install stores kilometers, so
  // convert and round to the nearest 500 km — 10,000 mi reads as 16,000 km,
  // the way a km-based service schedule is written, not 16,093.
  const { getUnits, factor } = require('../services/units');
  const f = factor('distance', 'mi', getUnits().distance);
  const toStored = (mi) => (mi == null ? null : f === 1 ? mi : Math.round((mi * f) / 500) * 500);
  // Replace the existing factory intervals in one transaction, so a failure
  // can't leave the truck with none. The old ones go to the trash, where an
  // owner's edits to them can be recovered.
  let trashed = 0;
  db.transaction(() => {
    const old = db.prepare('SELECT id, service_type FROM service_intervals WHERE user_vehicle_id = ? AND is_factory = 1').all(vehicle_id);
    for (const row of old) {
      if (trash.moveToTrash(db, 'service_intervals', row.id, { kind: 'Service interval', title: row.service_type })) trashed++;
    }
    for (const fi of factoryList) {
      ins.run(vehicle_id, fi.service_type, toStored(fi.interval_miles), fi.interval_months, fi.notes);
    }
  })();
  res.json({ ok: true, count: factoryList.length, trashed });
});

// PATCH /api/intervals/mileage — "update current mileage". Recorded as a dated
// odometer reading rather than overwriting the number, so the vehicle's
// mileage always traces back to a record you can see and correct.
router.patch('/mileage', (req, res) => {
  const { vehicle_id, current_mileage } = req.body;
  if (!vehicle_id) return res.status(400).json({ error: 'vehicle_id required' });
  const odo = toInt(current_mileage);
  if (odo === null || odo <= 0) return res.status(400).json({ error: 'current_mileage must be a positive number' });
  const db = getDb();
  const today = localDate();
  const r = db.prepare("INSERT INTO mileage_log (user_vehicle_id, date, odometer, note) VALUES (?, ?, ?, 'Updated from Maintenance')")
    .run(vehicle_id, today, odo);
  const result = afterWrite(db, vehicle_id, { date: today, odometer: odo, self: { source: 'mileage_log', id: r.lastInsertRowid } });
  res.json({ ok: true, current_mileage: result.current_mileage, odometerWarning: result.warning });
});

module.exports = { router, getFactoryIntervals };
