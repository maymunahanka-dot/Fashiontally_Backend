const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { aiChatLimiter } = require('../middleware/rateLimiters');
const { postChat, getChat, postNewChat, postActionResult, getUsage, getCredits, postVerifyCredits, postResetUsage, getPlanCredits } = require('../controllers/aiAssistantController');

// AI assistant (reads data; drafts creates/edits that the person confirms; never deletes)
router.post('/chat', verifyToken, aiChatLimiter, postChat);
router.get('/chat', verifyToken, getChat);
router.post('/chat/new', verifyToken, postNewChat);
router.post('/chat/action', verifyToken, postActionResult); // confirmed / cancelled draft cards
router.get('/usage', verifyToken, getUsage);
router.get('/plan-credits', getPlanCredits);                     // public: credits per plan (pricing cards)
router.get('/credits', verifyToken, getCredits);                // AI credits + packs to buy
router.post('/credits/verify', verifyToken, postVerifyCredits);  // add a pack after paying on the website
router.post('/usage/reset', verifyToken, postResetUsage); // testing only (AI_ALLOW_USAGE_RESET=true)

module.exports = router;
