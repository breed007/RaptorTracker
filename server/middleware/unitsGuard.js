// Quick Add entries saved offline carry the units they were typed in, as
// X-RaptorTracker-Units: <distance>/<volume>. If the owner has switched units
// since, storing the numbers as-is would turn miles into kilometers, so the
// request is refused and the entry stays in the phone's list for the owner to
// re-enter. Requests without the header are unaffected.
const { getUnits } = require('../services/units');

function unitsGuard() {
  return (req, res, next) => {
    const sent = req.get('X-RaptorTracker-Units');
    if (!sent || req.method !== 'POST') return next();
    const [distance, volume] = String(sent).split('/');
    const now = getUnits();
    if (distance === now.distance && volume === now.volume) return next();
    return res.status(422).json({
      error: `This was saved in ${distance} and ${volume}, but the app now uses ${now.distance} and ${now.volume}. Discard it and enter it again.`,
    });
  };
}

module.exports = { unitsGuard };
