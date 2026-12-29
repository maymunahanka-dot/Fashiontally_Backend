const express = require('express');
const router = express.Router();
const { createTransaction, deleteTransaction, editTransaction, getTransaction, getTransactionByEmail } = require('../controllers/transactionController');
const { getLink, addLink, removeLink } = require('../controllers/financeLinkController');
const { verifyToken } = require('../middleware/auth');

router.post('/create', verifyToken, createTransaction);
router.delete('/delete/:id', verifyToken, deleteTransaction);
router.put('/edit/:id', verifyToken, editTransaction);
router.get('/get/:id', verifyToken, getTransaction);
// Money of an invoice, an order or a stock purchase in Finance
router.get('/link/:kind/:id', verifyToken, getLink);
router.post('/link/:kind/:id', verifyToken, addLink);
router.post('/link/:kind/:id/remove', verifyToken, removeLink);
router.get('/list', verifyToken, getTransactionByEmail);

module.exports = router;
