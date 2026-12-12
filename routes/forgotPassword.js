const express = require('express');
const router = express.Router();
const { forgotPassword } = require('../controllers/forgotPasswordController');
const { otpSendLimiter } = require('../middleware/rateLimiters');
// The human check (Turnstile) is on the website/app only for now. To make the server check it
// too, add requireHuman from ../middleware/turnstile here and set TURNSTILE_SECRET_KEY.

// same per-device limit as sending codes (10 every 15 minutes)
router.post('/forgot-password', otpSendLimiter, forgotPassword);

module.exports = router;
