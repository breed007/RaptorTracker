const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { openZip } = require('../services/zipReader');
const { isAllowedUpload } = require('../services/uploads');
const Database = require('better-sqlite3');
const { getDb, closeDb, DB_PATH, DATA_DIR } = require('../db');
const { pipeBackupTo, listBackups, runScheduledBackup, BACKUP_DIR } = require('../services/backupArchive');
const { getAllSettings, setSetting } = require('../services/settings');
const offsite = require('../services/offsite');
const { UploadRejected, uploadErrors } = require('../middleware/uploadErrors');
const { asyncRoute } = require('../lib/asyncRoute');
const { publicMessage } = require('../lib/publicError');
const { snapshotTokens, mergeTokens } = require('../services/apiTokens');

const router = express.Router();
const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads';

// Store the uploaded restore archive to disk (can be large), then read it.
const restoreUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, DATA_DIR),
    filename: (req, file, cb) => cb(null, `restore-upload-${Date.now()}.zip`),
  }),
  fileFilter: (req, file, cb) => {
    const ok = file.originalname.toLowerCase().endsWith('.zip');
    cb(ok ? null : new UploadRejected('Backup must be a .zip file'), ok);
  },
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2 GB
});

// GET /api/backup — download a full snapshot (database + uploads) as a ZIP
router.get('/', (req, res) => {
  const dateStr = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="raptortracker-backup-${dateStr}.zip"`);
  pipeBackupTo(res).catch((err) => {
    console.error('[error] backup download failed:', err.stack || err);
    if (!res.headersSent) res.status(500).json({ error: publicMessage(err) });
    else res.destroy(err);
  });
});

// ── Scheduled backups ─────────────────────────────────────────────────────────

// GET /api/backup/settings
router.get('/settings', (req, res) => {
  const s = getAllSettings();
  res.json({
    enabled: s.backup_enabled === 'true',
    hour: parseInt(s.backup_hour || '3', 10),
    keep: parseInt(s.backup_keep || '7', 10),
    backups: listBackups(),
  });
});

// PUT /api/backup/settings
router.put('/settings', (req, res) => {
  const { enabled, hour, keep } = req.body;
  if (enabled != null) setSetting('backup_enabled', enabled ? 'true' : 'false');
  if (hour != null) {
    const h = parseInt(hour, 10);
    if (!isNaN(h) && h >= 0 && h <= 23) setSetting('backup_hour', String(h));
  }
  if (keep != null) {
    const k = parseInt(keep, 10);
    if (!isNaN(k) && k >= 1 && k <= 90) setSetting('backup_keep', String(k));
  }
  const s = getAllSettings();
  res.json({
    enabled: s.backup_enabled === 'true',
    hour: parseInt(s.backup_hour || '3', 10),
    keep: parseInt(s.backup_keep || '7', 10),
    backups: listBackups(),
  });
});

// POST /api/backup/run — take a scheduled-style backup right now
router.post('/run', asyncRoute(async (req, res) => {
  try {
    const keep = parseInt(getAllSettings().backup_keep || '7', 10);
    const result = await runScheduledBackup(keep);
    const sent = await offsite.pushBackup(path.join(BACKUP_DIR, result.name));
    res.json({ ok: true, ...result, offsite: sent, backups: listBackups() });
  } catch (err) {
    console.error('[error] backup failed:', err.stack || err);
    res.status(500).json({ error: publicMessage(err) });
  }
}));

// ── Off-box copies ───────────────────────────────────────────────────────────

// GET /api/backup/offsite — destination settings (secrets withheld) and the last result.
router.get('/offsite', (req, res) => res.json(offsite.publicConfig()));

// PUT /api/backup/offsite — save the destination. Blank secrets keep the stored one.
router.put('/offsite', (req, res) => {
  try {
    res.json(offsite.saveConfig(req.body || {}));
  } catch (err) {
    if (err instanceof offsite.OffsiteError) return res.status(400).json({ error: err.message });
    throw err;
  }
});

// POST /api/backup/offsite/test — write and delete a small file at the destination.
router.post('/offsite/test', asyncRoute(async (req, res) => {
  try {
    res.json(await offsite.testConnection());
  } catch (err) {
    res.status(400).json({ error: err.name === 'TimeoutError' ? 'The destination did not answer in time.' : err.message });
  }
}));

// POST /api/backup/offsite/push — send the newest stored backup now (taking one if there are none).
router.post('/offsite/push', asyncRoute(async (req, res) => {
  let newest = listBackups()[0];
  if (!newest) {
    const keep = parseInt(getAllSettings().backup_keep || '7', 10);
    newest = { name: (await runScheduledBackup(keep)).name };
  }
  const result = await offsite.pushBackup(path.join(BACKUP_DIR, newest.name));
  res.status(result.ok ? 200 : 502).json({ ...result, status: offsite.publicConfig() });
}));

// GET /api/backup/file/:name — download a stored backup
router.get('/file/:name', (req, res) => {
  const name = path.basename(req.params.name); // never allow traversal
  if (!name.endsWith('.zip')) return res.status(400).json({ error: 'Invalid backup file' });
  const full = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Not found' });
  res.download(full, name);
});

// DELETE /api/backup/file/:name
router.delete('/file/:name', (req, res) => {
  const name = path.basename(req.params.name);
  const full = path.join(BACKUP_DIR, name);
  if (!name.endsWith('.zip') || !fs.existsSync(full)) return res.status(404).json({ error: 'Not found' });
  fs.unlinkSync(full);
  res.json({ ok: true, backups: listBackups() });
});

// POST /api/restore — replace the database and uploads from a backup ZIP
router.post('/restore', restoreUpload.single('backup'), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No backup file uploaded' });

  const uploadedZipPath = req.file.path;
  const tmpDbPath = path.join(DATA_DIR, `restore-tmp-${Date.now()}.db`);
  const dbSnapshot = `${DB_PATH}.pre-restore`;
  const uploadsSnapshot = `${UPLOAD_DIR}.pre-restore`;
  let zip = null;
  let hadDb = false, swapped = false, uploadsMoved = false;
  const cleanup = () => {
    if (zip) zip.close();
    try { fs.unlinkSync(uploadedZipPath); } catch (_) {}
    // Opening the candidate to validate it can leave -wal/-shm beside it.
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(tmpDbPath + suffix); } catch (_) {}
    }
  };
  const removeWal = () => {
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(DB_PATH + suffix); } catch (_) {}
    }
  };

  try {
    // Streamed, size-checked extraction: a restore no longer needs the whole
    // archive in memory, so it works on a Raspberry Pi with a large backup.
    zip = await openZip(uploadedZipPath);
    const dbEntry = zip.find(n => n === 'raptortracker.db' || n.endsWith('/raptortracker.db'));
    if (!dbEntry) {
      cleanup();
      return res.status(400).json({ error: 'Not a valid RaptorTracker backup (raptortracker.db not found in archive).' });
    }

    // 1) Write the candidate DB to a temp file and validate it BEFORE touching anything live
    // Photos live in uploads/, so even years of records keep the database in
    // the tens of MB. Anything near this ceiling is not a RaptorTracker backup.
    await zip.extractTo(dbEntry, tmpDbPath, 512 * 1024 * 1024);
    try {
      const test = new Database(tmpDbPath, { readonly: true });
      // Will throw if this isn't a RaptorTracker database
      test.prepare('SELECT COUNT(*) AS c FROM user_vehicles').get();
      test.close();
    } catch (e) {
      try { fs.unlinkSync(tmpDbPath); } catch (_) {}
      cleanup();
      return res.status(400).json({ error: 'The archive does not contain a valid RaptorTracker database.' });
    }

    // 2) Snapshot the CURRENT database first, so a mid-restore crash is always recoverable.
    //    Flush the WAL into the main file, close the handle, then copy it aside.
    try { getDb().pragma('wal_checkpoint(TRUNCATE)'); } catch (_) {}
    const tokens = snapshotTokens(getDb());
    closeDb();
    try { fs.rmSync(dbSnapshot, { force: true }); } catch (_) {}
    if (fs.existsSync(DB_PATH)) { fs.copyFileSync(DB_PATH, dbSnapshot); hadDb = true; }

    // 3) Remove the stale (checkpointed) WAL/SHM, then ATOMICALLY replace the db file.
    //    A rename over an existing file is atomic on the same filesystem, so at every
    //    instant DB_PATH holds either the old or the new database — never nothing.
    removeWal();
    fs.renameSync(tmpDbPath, DB_PATH);
    swapped = true;

    // 4) Reconcile uploads: move the current set aside (recoverable) and extract a clean
    //    set from the backup, so the restore is a faithful snapshot with no orphans.
    //    If the move fails, stop: extracting over the live folder would mix old and new.
    try { fs.rmSync(uploadsSnapshot, { recursive: true, force: true }); } catch (_) {}
    if (fs.existsSync(UPLOAD_DIR)) {
      try {
        fs.renameSync(UPLOAD_DIR, uploadsSnapshot);
      } catch (e) {
        throw new Error(`could not move the current uploads folder aside (${e.code || e.message})`);
      }
      uploadsMoved = true;
    }
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    let restoredFiles = 0;
    for (const entry of zip.filter(n => n.startsWith('uploads/'))) {
      const base = path.basename(entry.fileName);
      if (!base || base.startsWith('.') || !isAllowedUpload(base)) continue;
      await zip.extractTo(entry, path.join(UPLOAD_DIR, base));
      restoredFiles++;
    }

    cleanup();
    // Re-open immediately so migrations run against the restored DB. A backup
    // whose migrations fail lands in the catch below and is rolled back.
    mergeTokens(getDb(), tokens);
    res.json({ ok: true, restoredFiles, snapshot: path.basename(dbSnapshot) });
  } catch (err) {
    try { fs.unlinkSync(tmpDbPath); } catch (_) {}
    cleanup();
    console.error('[error] restore failed:', err.stack || err);
    if (!swapped && !uploadsMoved) {
      // Nothing live was touched; the database may only have been closed.
      try { getDb(); } catch (_) {}
      return res.status(500).json({ error: `Restore failed: ${publicMessage(err)}. Nothing was changed.` });
    }
    try {
      rollback();
      res.status(500).json({ error: `Restore failed: ${publicMessage(err)}. Your previous data was put back.` });
    } catch (rbErr) {
      console.error('[error] restore rollback failed:', rbErr.stack || rbErr);
      res.status(500).json({ error: `Restore failed: ${publicMessage(err)}, and putting the previous data back also failed. Your previous database is saved as ${path.basename(dbSnapshot)} and your uploads as ${path.basename(uploadsSnapshot)} in the data folder.` });
    }
  }

  // Put the pre-restore database and uploads back. The snapshots are copied or
  // moved, never deleted, until both halves are back in place.
  function rollback() {
    closeDb();
    if (swapped) {
      removeWal();
      if (hadDb) fs.copyFileSync(dbSnapshot, DB_PATH);
      else fs.rmSync(DB_PATH, { force: true });
    }
    if (uploadsMoved) {
      fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
      fs.renameSync(uploadsSnapshot, UPLOAD_DIR);
    }
    getDb();
  }
}));

router.use(uploadErrors);

module.exports = router;
