const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth');
const { aiChatLimiter } = require('../middleware/rateLimiters');
const { postChat, getChat, postNewChat, getUsage } = require('../controllers/aiAssistantController');

// AI assistant (read-only, version 1)
router.post('/chat', verifyToken, aiChatLimiter, postChat);
router.get('/chat', verifyToken, getChat);
router.post('/chat/new', verifyToken, postNewChat);
router.get('/usage', verifyToken, getUsage);

module.exports = router;
