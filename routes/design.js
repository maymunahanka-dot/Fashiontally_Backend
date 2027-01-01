const express = require('express');
const router = express.Router();
const multer = require('multer');
const { 
  createDesign, 
  deleteDesign, 
  editDesign, 
  getDesign, 
  getDesignByEmail,
  MAX_IMAGES,
} = require('../controllers/designController');
const { verifyToken } = require('../middleware/auth');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});

// "images": up to 3 new photos. "image": the one photo older apps send
const photos = (req, res, next) =>
  upload.fields([{ name: 'image', maxCount: 1 }, { name: 'images', maxCount: MAX_IMAGES }])(req, res, (err) => {
    if (!err) return next();
    const error = { LIMIT_UNEXPECTED_FILE: `You can add up to ${MAX_IMAGES} photos`, LIMIT_FILE_SIZE: 'Photos must be under 10 MB' }[err.code] || err.message;
    res.status(400).json({ success: false, error });
  });

router.post('/create', verifyToken, photos, createDesign);
router.delete('/delete/:id', verifyToken, deleteDesign);
router.put('/edit/:id', verifyToken, photos, editDesign);
router.get('/get/:id', verifyToken, getDesign);
router.get('/list', verifyToken, getDesignByEmail);

module.exports = router;
