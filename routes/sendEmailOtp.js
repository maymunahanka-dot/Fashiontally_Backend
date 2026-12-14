const express = require('express');
const router = express.Router();
const { sendEmailOtp, verifyEmailOtp } = require('../controllers/sendEmailOtpController');
const { otpSendLimiter, otpVerifyLimiter } = require('../middleware/rateLimiters');
const { requireHuman, humanCheckStatus } = require('../middleware/turnstile');

// "Verify you are human" (Turnstile) once TURNSTILE_SECRET_KEY is set, see middleware/turnstile
router.post('/send-email-otp', otpSendLimiter, requireHuman, sendEmailOtp);
router.get('/human-check', humanCheckStatus);
router.post('/verify-email-otp', otpVerifyLimiter, verifyEmailOtp);

module.exports = router;
