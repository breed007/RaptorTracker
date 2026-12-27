// Helpers shared by the write routes.

// A record for a vehicle that doesn't exist would fail the foreign key and
// surface as a 500. Answer 404 instead. Returns false after sending the 404.
function ensureVehicle(db, id, res) {
  if (id != null && id !== '' && db.prepare('SELECT 1 FROM user_vehicles WHERE id = ?').get(id)) return true;
  res.status(404).json({ error: 'Vehicle not found' });
  return false;
}

// Builds the SET clause of a partial update: only fields present in the
// request body change, so an edit form that sends three fields doesn't null
// out the rest. `fields` maps a column to a function that turns the incoming
// value into the stored one.
function partialUpdate(body, fields) {
  const cols = [];
  const values = [];
  for (const [col, convert] of Object.entries(fields)) {
    if (body[col] === undefined) continue;
    cols.push(`${col} = ?`);
    values.push(convert(body[col]));
  }
  return { set: cols.join(', '), values };
}

const asText = (v) => (v === null || v === '' ? null : String(v));

module.exports = { ensureVehicle, partialUpdate, asText };
