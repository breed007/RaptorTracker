// What an error may say to the browser. SQLite's messages quote table and
// column names and sometimes SQL, and Node's file errors quote absolute
// paths, so those reach the server log in full and the browser only by code.
// Errors the app raises on purpose (a status under 500, or no code) pass
// through, since their text was written for the owner.
function publicMessage(err) {
  if (!err) return 'Unknown error';
  if (err.status && err.status < 500) return err.message;
  const code = typeof err.code === 'string' ? err.code : '';
  if (code.startsWith('SQLITE_') || err.name === 'SqliteError') return `a database error (${code || 'SQLite'}); details are in the server log`;
  if (/^E[A-Z]+$/.test(code)) return `a file system error (${code}); details are in the server log`;
  return err.message;
}

module.exports = { publicMessage };
