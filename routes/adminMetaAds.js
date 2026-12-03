const express = require('express');
const router = express.Router();
const { getSummary, getUsers } = require('../controllers/adminMetaAdsController');
const { verifyAdminToken } = require('../middleware/adminAuth');

// Read-only Meta Ads numbers for the admin
router.get('/summary', verifyAdminToken, getSummary);
router.get('/users', verifyAdminToken, getUsers);

module.exports = router;
