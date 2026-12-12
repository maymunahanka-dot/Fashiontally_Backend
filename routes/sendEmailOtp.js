const express = require('express');
const router = express.Router();
const { sendEmailOtp, verifyEmailOtp } = require('../controllers/sendEmailOtpController');
const { otpSendLimiter, otpVerifyLimiter } = require('../middleware/rateLimiters');
// The human check (Turnstile) is on the website/app only for now. To make the server check it
// too, add requireHuman from ../middleware/turnstile here and set TURNSTILE_SECRET_KEY.

router.post('/send-email-otp', otpSendLimiter, sendEmailOtp);
router.post('/verify-email-otp', otpVerifyLimiter, verifyEmailOtp);

module.exports = router;
