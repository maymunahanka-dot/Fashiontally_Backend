const express = require('express');
const { rateLimit } = require('express-rate-limit');
const router = express.Router();
const c = require('../controllers/staffClockController');

// Wrong tries only: a whole shop may sign in from one internet connection
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  handler: (_req, res) => res.status(429).json({ success: false, error: 'Too many wrong tries. Please wait 15 minutes.' }),
});

router.post('/login', loginLimiter, c.login);
router.get('/me', c.verifyStaff, c.me);
router.get('/orders', c.verifyStaff, c.orders);
router.post('/clock-in', c.verifyStaff, c.clockIn);
router.post('/clock-out', c.verifyStaff, c.clockOut);

module.exports = router;
