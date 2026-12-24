/**
 * Photos sent to the AI assistant (a design, finished work, a fabric, or a paper with
 * measurements / client details written on it).
 *
 * The app shrinks each photo and sends it as a "data:image/jpeg;base64,..." string.
 * Here we check it, save it to Cloudinary (so a record can use it later), and give the
 * AI the photo itself for this one message. Older messages only say "[Photo 2 attached]",
 * so a photo is paid for (in AI tokens) only once.
 */
const cloudinary = require('../../config/cloudinary');

const MAX_PHOTOS_PER_MESSAGE = 3;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024; // after decoding; the app sends much smaller ones
const DATA_URL = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Checks the photos in a chat request. Returns [{ mime, buffer, dataUrl }] (maybe empty).
 * Throws an Error with status 400 when something is wrong.
 */
function readPhotos(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw badRequest('Photos must be a list');
  if (list.length > MAX_PHOTOS_PER_MESSAGE) throw badRequest(`You can send up to ${MAX_PHOTOS_PER_MESSAGE} photos at a time`);
  return list.map((item) => {
    const match = DATA_URL.exec(String(item || ''));
    if (!match) throw badRequest('Only JPG, PNG or WEBP photos can be sent');
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length) throw badRequest('A photo is empty');
    if (buffer.length > MAX_PHOTO_BYTES) throw badRequest('A photo is too big (max 4 MB)');
    const mime = match[1] === 'jpg' ? 'jpeg' : match[1];
    return { mime: `image/${mime}`, buffer, dataUrl: `data:image/${mime};base64,${match[2]}` };
  });
}

/** Saves one photo to Cloudinary and returns its https link. */
function savePhoto(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: process.env.AI_PHOTO_FOLDER || 'ai-photos', resource_type: 'image' },
      (error, result) => (error ? reject(error) : resolve(result.secure_url))
    );
    stream.end(buffer);
  });
}

/** Saves all photos (in order). Returns their links. */
const savePhotos = (photos) => Promise.all(photos.map((p) => savePhoto(p.buffer)));

module.exports = { readPhotos, savePhotos, MAX_PHOTOS_PER_MESSAGE };
