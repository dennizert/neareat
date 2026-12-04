// /api/logs — admin kullanıcı aktivite logları sorgu rotası (yalnızca admin).
const router = require('express').Router();
const authenticate = require('../middleware/auth');
const { requireAdmin } = require('../middleware/roles');
const { requireAdminMfa, adminWebOnlyGuard } = require('../middleware/adminGate');
const { getLogs } = require('../controllers/logController');

// #547: çerezli istek 2FA ister; ADMIN_WEB_ONLY açıkken Bearer reddedilir.
router.get('/', adminWebOnlyGuard(), authenticate, requireAdmin, requireAdminMfa, getLogs);

module.exports = router;
