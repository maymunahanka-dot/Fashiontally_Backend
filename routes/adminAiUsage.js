const express = require('express');
const router = express.Router();
const { verifyAdminToken } = require('../middleware/adminAuth');
const { getAdminUsage } = require('../controllers/aiAssistantController');

// Admin: AI assistant cost and use
router.get('/', verifyAdminToken, getAdminUsage);

module.exports = router;
