const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { randomUUID: uuidv4 } = require('crypto');
const { getDb } = require('../db');
const { jsonList } = require('../lib/json');
const { afterWrite } = require('../services/odometer');
const trash = require('../services/trash');
const { toNum, toInt } = require('../lib/parse');
const { detachUpload } = require('../services/uploads');
const { UploadRejected, uploadErrors } = require('../middleware/uploadErrors');
const { ensureVehicle } = require('../lib/writes');

const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads';
const router = express.Router();

const attachmentStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `maint-${uuidv4()}${ext}`);
  },
});

const attachmentUpload = multer({
  storage: attachmentStorage,
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.tiff', '.tif', '.pdf'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) return cb(null, true);
    cb(new UploadRejected('Only images (JPEG, PNG, WEBP, TIFF) and PDF files are allowed'), false);
  },
  limits: { fileSize: 20 * 1024 * 1024 },
});

function parseRow(r) {
  return { ...r, attachments: jsonList(r.attachments) };
}

router.get('/', (req, res) => {
  const db = getDb();
  const { vehicle_id } = req.query;
  if (!vehicle_id) return res.status(400).json({ error: 'vehicle_id required' });
  const rows = db.prepare(
    'SELECT * FROM maintenance_log WHERE user_vehicle_id = ? ORDER BY date_performed DESC'
  ).all(vehicle_id);
  res.json(rows.map(parseRow));
});

router.post('/', (req, res) => {
  const db = getDb();
  const { user_vehicle_id, service_type, date_performed, mileage, cost, vendor, notes, service_provider_type } = req.body;
  if (!user_vehicle_id || !service_type || !date_performed) {
    return res.status(400).json({ error: 'user_vehicle_id, service_type, and date_performed are required' });
  }
  if (!ensureVehicle(db, user_vehicle_id, res)) return;
  const provider = ['dealership', 'independent', 'owner'].includes(service_provider_type) ? service_provider_type : null;
  const result = db.prepare(`
    INSERT INTO maintenance_log (user_vehicle_id, service_type, date_performed, mileage, cost, vendor, notes, service_provider_type, attachments)
    VALUES (?,?,?,?,?,?,?,?,'[]')
  `).run(user_vehicle_id, service_type, date_performed,
         toInt(mileage), toNum(cost),
         vendor || null, notes || null, provider);
  // A service logged at a higher mileage moves the truck forward, like a fill-up.
  const { warning } = afterWrite(db, user_vehicle_id,
    { date: date_performed, odometer: mileage, self: { source: 'maintenance_log', id: result.lastInsertRowid } });
  const created = db.prepare('SELECT * FROM maintenance_log WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ ...parseRow(created), odometerWarning: warning });
});

router.put('/:id', (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, user_vehicle_id FROM maintenance_log WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { service_type, date_performed, mileage, cost, vendor, notes, service_provider_type } = req.body;
  const provider = ['dealership', 'independent', 'owner'].includes(service_provider_type) ? service_provider_type : null;
  db.prepare(`
    UPDATE maintenance_log SET service_type=?, date_performed=?, mileage=?, cost=?, vendor=?, notes=?, service_provider_type=?
    WHERE id=?
  `).run(service_type, date_performed,
         toInt(mileage), toNum(cost),
         vendor || null, notes || null, provider, req.params.id);
  const { warning } = afterWrite(db, existing.user_vehicle_id,
    { date: date_performed, odometer: mileage, self: { source: 'maintenance_log', id: req.params.id } });
  res.json({ ok: true, odometerWarning: warning });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, user_vehicle_id, service_type, date_performed FROM maintenance_log WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // Attachments stay on disk while the record is in the trash.
  const trashed = trash.moveToTrash(db, 'maintenance_log', existing.id, {
    kind: 'Service record', title: `${existing.service_type} (${existing.date_performed})` });
  afterWrite(db, existing.user_vehicle_id);
  res.json({ ok: true, trashed });
});

// ── Attachments ───────────────────────────────────────────────────────────────

router.post('/:id/attachments', attachmentUpload.array('attachments', 10), (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, attachments FROM maintenance_log WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No files uploaded' });

  const current = jsonList(existing.attachments);
  const added = req.files.map(f => `/uploads/${f.filename}`);
  const updated = [...current, ...added];

  db.prepare('UPDATE maintenance_log SET attachments = ? WHERE id = ?')
    .run(JSON.stringify(updated), req.params.id);
  res.json({ attachments: updated });
});

router.delete('/:id/attachments/:filename', (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, attachments FROM maintenance_log WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });

  const updated = detachUpload(UPLOAD_DIR, jsonList(existing.attachments), req.params.filename);
  if (!updated) return res.status(404).json({ error: 'That file is not attached to this record' });
  db.prepare('UPDATE maintenance_log SET attachments = ? WHERE id = ?')
    .run(JSON.stringify(updated), req.params.id);
  res.json({ attachments: updated });
});

router.use(uploadErrors);

module.exports = router;
