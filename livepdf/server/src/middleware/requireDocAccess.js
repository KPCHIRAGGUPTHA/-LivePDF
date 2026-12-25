const { canAccessDoc } = require('../utils/docAccess');

/**
 * Blocks /documents/:docId/... requests from anyone who cannot open the document.
 * Run after auth or softAuth. Share-link viewers send their link token, and for
 * protected links the ticket from POST /share/:token/unlock, as headers.
 */
async function requireDocAccess(req, res, next) {
  const allowed = await canAccessDoc({
    docId: req.params.docId,
    shareToken: req.get('x-share-token'),
    unlockTicket: req.get('x-unlock-ticket'),
    user: req.user,
  });
  // Same answer for a missing document, so ids cannot be probed.
  if (!allowed) return res.status(403).json({ error: 'You do not have access to this document' });
  next();
}

module.exports = requireDocAccess;
