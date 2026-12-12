const express = require('express');
const router = express.Router();
const { sendEmailOtp, verifyEmailOtp } = require('../controllers/sendEmailOtpController');
const { otpSendLimiter, otpVerifyLimiter } = require('../middleware/rateLimiters');
const { requireHuman } = require('../middleware/turnstile');

router.post('/send-email-otp', otpSendLimiter, requireHuman, sendEmailOtp);
router.post('/verify-email-otp', otpVerifyLimiter, verifyEmailOtp);

module.exports = router;
