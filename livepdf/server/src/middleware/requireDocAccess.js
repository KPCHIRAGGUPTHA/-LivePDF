const { getDocAccess } = require('../utils/docAccess');

/**
 * Blocks /documents/:docId/... requests from anyone who cannot open the document.
 * Run after auth or softAuth. Share-link viewers send their link token, and for
 * protected links the ticket from POST /share/:token/unlock, as headers.
 */
async function requireDocAccess(req, res, next) {
  const access = await getDocAccess({
    docId: req.params.docId,
    shareToken: req.get('x-share-token'),
    unlockTicket: req.get('x-unlock-ticket'),
    user: req.user,
  });
  // Same answer for a missing document, so ids cannot be probed.
  if (!access) return res.status(403).json({ error: 'You do not have access to this document' });
  req.docAccess = access;
  next();
}

// Run after requireDocAccess: enforces the link's "allow comments" setting.
function requireCanComment(req, res, next) {
  if (!req.docAccess?.canComment) {
    return res.status(403).json({ error: 'Comments are disabled for this link' });
  }
  next();
}

module.exports = requireDocAccess;
module.exports.requireCanComment = requireCanComment;
