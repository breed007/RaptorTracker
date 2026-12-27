const multer = require('multer');

// Thrown by a multer fileFilter when a file isn't a type the route accepts.
// Its message is written for the owner, so it is safe to show as-is.
class UploadRejected extends Error {
  constructor(message) {
    super(message);
    this.name = 'UploadRejected';
    this.status = 400;
  }
}

// Router-level error handler for upload routes. Only upload problems the
// owner can fix (too large, wrong field, wrong file type) become a 400 with
// their message. Anything else, a database error included, goes on to the
// app's last-resort handler, which logs it and answers with a generic 500
// instead of showing SQL to the browser.
function uploadErrors(err, req, res, next) {
  if (err instanceof multer.MulterError || err instanceof UploadRejected) {
    return res.status(400).json({ error: err.message });
  }
  next(err);
}

module.exports = { UploadRejected, uploadErrors };
