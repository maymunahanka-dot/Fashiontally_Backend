const express = require('express');
const router = express.Router();
const { forgotPassword } = require('../controllers/forgotPasswordController');
const { otpSendLimiter } = require('../middleware/rateLimiters');
const { requireHuman } = require('../middleware/turnstile');

// same per-device limit as sending codes (10 every 15 minutes)
router.post('/forgot-password', otpSendLimiter, requireHuman, forgotPassword);

module.exports = router;
