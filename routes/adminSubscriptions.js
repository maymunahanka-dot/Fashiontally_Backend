const express = require('express');
const router = express.Router();
const {
  getSubscriptions, getSubscriptionHistory,
  grantTrial,
  cancelSubscription,
  recoverPayment,
  recordPayment,
  bulkSubscriptions,
} = require('../controllers/adminSubscriptionsController');
const { verifyAdminToken } = require('../middleware/adminAuth');

router.get('/list', verifyAdminToken, getSubscriptions);
router.get('/history', verifyAdminToken, getSubscriptionHistory);
router.post('/grant-trial', verifyAdminToken, grantTrial);
router.post('/cancel', verifyAdminToken, cancelSubscription);
router.post('/recover-payment', verifyAdminToken, recoverPayment);
router.post('/record-payment', verifyAdminToken, recordPayment);
router.post('/bulk', verifyAdminToken, bulkSubscriptions);

module.exports = router;
