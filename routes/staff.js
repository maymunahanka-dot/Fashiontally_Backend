const express = require('express');
const router = express.Router();
const { getStaff, createStaff, editStaff, deleteStaff } = require('../controllers/staffController');
const att = require('../controllers/attendanceController');
const { verifyToken } = require('../middleware/auth');

router.get('/list', verifyToken, getStaff);
router.post('/create', verifyToken, createStaff);
router.put('/edit/:id', verifyToken, editStaff);
router.delete('/delete/:id', verifyToken, deleteStaff);

// Staff logins and attendance (the staff's own side is /api/staff-clock)
router.post('/login/:id', verifyToken, att.saveLogin);
router.get('/attendance-settings', verifyToken, att.getAttendanceSettings);
router.put('/attendance-settings', verifyToken, att.saveAttendanceSettings);
router.get('/attendance', verifyToken, att.getDay);
router.get('/attendance/:id', verifyToken, att.getPerson);
router.put('/attendance/:id/:date', verifyToken, att.editDay);

module.exports = router;
