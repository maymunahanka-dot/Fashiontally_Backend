const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { createPaymentLink, getPaymentLink, linkAsLogin } = require('../controllers/paymentLinkController');
const { getCredits, postVerifyCredits } = require('../controllers/aiAssistantController');
const { verifyToken } = require('../middleware/auth');

// Links are random 256-bit tokens; this just stops anyone hammering the endpoint.
const lookupLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });

// The mobile app asks for a link, then opens it in the in-app browser.
router.post('/create', verifyToken, createPaymentLink);
// The web /pay page reads who is paying from the link.
router.get('/:token', lookupLimiter, getPaymentLink);
// The web /pay-credits page (opened from the app): AI credits left + packs, and confirm a pack payment.
router.get('/:token/ai-credits', lookupLimiter, linkAsLogin, getCredits);
router.post('/:token/ai-credits/verify', lookupLimiter, linkAsLogin, postVerifyCredits);

module.exports = router;
