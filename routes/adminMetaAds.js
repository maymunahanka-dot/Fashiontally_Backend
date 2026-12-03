const express = require('express');
const router = express.Router();
const { getSummary, getUsers, getSetup, postTestEvent } = require('../controllers/adminMetaAdsController');
const { verifyAdminToken } = require('../middleware/adminAuth');

// Read-only Meta Ads numbers for the admin
router.get('/summary', verifyAdminToken, getSummary);
router.get('/users', verifyAdminToken, getUsers);

// Conversions API setup + a one-off test event for Events Manager → Test Events
router.get('/setup', verifyAdminToken, getSetup);
router.post('/test-event', verifyAdminToken, postTestEvent);

module.exports = router;
