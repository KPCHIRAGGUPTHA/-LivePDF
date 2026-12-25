const jwt = require('jsonwebtoken');
const pool = require('../config/db');

// Derived key, so an unlock ticket can never be used as a login token (or vice versa).
function ticketKey() {
  return process.env.JWT_SECRET ? `${process.env.JWT_SECRET}:share-unlock` : null;
}

// Issued by POST /share/:token/unlock once the password has been checked.
function createUnlockTicket(linkId) {
  const key = ticketKey();
  return key ? jwt.sign({ linkId }, key, { expiresIn: '12h' }) : null;
}

function isValidUnlockTicket(ticket, linkId) {
  const key = ticketKey();
  if (!key || typeof ticket !== 'string') return false;
  try {
    return jwt.verify(ticket, key).linkId === linkId;
  } catch {
    return false;
  }
}

/**
 * May this viewer receive live updates for the document?
 * Mirrors the REST rules: owners and organisation members (documentController),
 * otherwise a live share link (shareController). Denies on anything else, including errors.
 */
async function canAccessDoc({ docId, shareToken, unlockTicket, user }) {
  if (typeof docId !== 'string' || !docId) return false;

  try {
    if (user?.id) {
      const member = await pool.query(
        `SELECT d.id
         FROM documents d
         LEFT JOIN organisation_documents od ON od.document_id = d.id
         LEFT JOIN organisation_members om ON om.organisation_id = od.organisation_id
         WHERE d.id = $1 AND (d.owner_id = $2 OR om.user_id = $2)
         LIMIT 1`,
        [docId, user.id]
      );
      if (member.rows.length > 0) return true;
    }

    if (typeof shareToken !== 'string' || !shareToken) return false;

    // Revoked links are deleted, so they simply return no row here.
    const result = await pool.query(
      `SELECT sl.id, sl.link_type, sl.expires_at, d.approval_status
       FROM share_links sl
       JOIN documents d ON d.id = sl.document_id
       WHERE sl.token = $1 AND sl.document_id = $2`,
      [shareToken, docId]
    );
    const link = result.rows[0];
    if (!link) return false;
    if (link.expires_at && new Date() > new Date(link.expires_at)) return false;

    switch (link.link_type) {
      case 'public':
        return link.approval_status !== 'Pending Review';
      case 'protected':
        return isValidUnlockTicket(unlockTicket, link.id);
      case 'private': {
        if (!user?.email) return false;
        const allowed = await pool.query(
          'SELECT id FROM share_link_recipients WHERE share_link_id = $1 AND email = $2',
          [link.id, user.email.toLowerCase()]
        );
        return allowed.rows.length > 0;
      }
      default:
        return false;
    }
  } catch (err) {
    console.error('Document access check failed:', err.message);
    return false;
  }
}

module.exports = { canAccessDoc, createUnlockTicket };
