const express = require('express');
const router = express.Router();
const { verifyAdminToken } = require('../middleware/adminAuth');
const { getAdminUsage, putAdminCredits } = require('../controllers/aiAssistantController');

// Admin: AI assistant cost and use
router.get('/', verifyAdminToken, getAdminUsage);
// Admin: monthly AI credits per plan
router.put('/credits', verifyAdminToken, putAdminCredits);

module.exports = router;
