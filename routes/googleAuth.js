const express = require('express');
const router = express.Router();
const { googleAuth } = require('../controllers/googleAuthController');

router.post('/google', googleAuth);

// Mobile app: Google sign-in in the phone's browser (see controllers/googleAppAuthController.js)
const { googleAppStart, googleAppCallback, googleAppExchange } = require('../controllers/googleAppAuthController');
router.get('/google/app-start', googleAppStart);
router.post('/google/app-callback', googleAppCallback);
router.post('/google/app-exchange', googleAppExchange);

module.exports = router;
