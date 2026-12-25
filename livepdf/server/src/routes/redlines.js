const express = require('express');
const router = express.Router({ mergeParams: true });
const redlineController = require('../controllers/redlineController');
const auth = require('../middleware/auth');
const requireDocAccess = require('../middleware/requireDocAccess');
const { requireCanComment } = requireDocAccess;

function softAuth(req, res, next) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return auth(req, res, next);
  }
  req.user = null;
  next();
}

// Redline endpoints
router.get('/', softAuth, requireDocAccess, redlineController.getRedlines);
router.post('/', softAuth, requireDocAccess, requireCanComment, redlineController.createRedline);
router.patch('/:id/decision', auth, redlineController.updateRedlineDecision);
router.post('/apply', auth, redlineController.applyAcceptedRedlines);

module.exports = router;
