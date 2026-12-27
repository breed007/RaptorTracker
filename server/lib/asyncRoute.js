// Express 4 doesn't catch a rejected promise from a route handler: the
// request hangs until the client gives up and the error never reaches the
// app's error handler. Wrapping an async handler forwards the rejection to
// next(), so the client gets a JSON error and the server log gets the stack.
// (Express 5 does this itself; the wrapper is then a no-op.)
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { asyncRoute };
