/**
 * services/photoCleanup.service.js
 *
 * Deletes photos from Cloudinary when the account that owned them is deleted.
 * Photo links come from user records, so nothing is trusted:
 *   - only our own cloud and upload folder
 *   - never a photo that another record still uses (checked after the account's
 *     records are gone; if that check fails, nothing is deleted)
 */

const cloudinary = require('../config/cloudinary');

/** Every collection that stores photo links → its fields */
const PHOTO_FIELDS = {
  fashiontally_designs:         ['imageUrl', 'images'],
  fashiontally_orders:          ['imageUrl', 'images'],
  feedback:                     ['imageUrl'],
  fashiontally_inventory:       ['imageUrl'],
  fashiontally_brand_settings:  ['logoUrl'],
  fashiontally_refab_listings:  ['images'],
  fashiontally_users:           ['logoUrl', 'photoURL'],
  auth_users:                   ['photoURL', 'logoUrl'],
  fashiontally_staff:           ['photoUrl'],
  fashiontally_support_tickets: ['attachments'],
  aichats:                      ['photos', 'messages.images'],
};

const BATCH = 100; // Cloudinary's limit per delete request

/** "https://res.cloudinary.com/<cloud>/image/upload/v123/img/abc.jpg" → "img/abc"; '' when not ours */
const publicIdFromUrl = (url) => {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  const folder = process.env.CLOUDINARY_UPLOAD_FOLDER || 'img';
  const m = /^https:\/\/res\.cloudinary\.com\/([^/]+)\/image\/upload\/(?:[^?#]*\/)?v\d+\/([^?#]+)$/.exec(String(url || ''));
  if (!cloud || !m || m[1] !== cloud) return '';
  const id = m[2].replace(/\.[a-z0-9]+$/i, '');
  // Unusual names can be spelled several ways in a link, so the "still used" check could miss them
  if (!/^[\w\-./]+$/.test(id)) return '';
  return id.startsWith(`${folder}/`) && id.length > folder.length + 1 ? id : '';
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The ids in this batch that some record still uses. */
const stillUsed = async (db, ids) => {
  const pattern = new RegExp(`/(?:${ids.map(escapeRegex).join('|')})(?:\\.[a-z0-9]+)?(?:[?#]|$)`, 'i');
  const used = new Set();
  await Promise.all(Object.entries(PHOTO_FIELDS).map(async ([name, fields]) => {
    const docs = await db.collection(name)
      .find({ $or: fields.map((f) => ({ [f]: pattern })) })
      .project(Object.fromEntries(fields.map((f) => [f, 1])))
      .toArray();
    const text = JSON.stringify(docs);
    for (const id of ids) if (text.includes(`/${id}`)) used.add(id);
  }));
  return used;
};

/**
 * @param {object} db - the MongoDB connection's db
 * @param {string[]} urls - photo links of the deleted records
 * @returns {Promise<{deleted: number, kept: number, errors: string[]}>}
 */
const deletePhotos = async (db, urls) => {
  const result = { deleted: 0, kept: 0, errors: [] };
  const ids = [...new Set(urls.map(publicIdFromUrl).filter(Boolean))];
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    try {
      const used = await stillUsed(db, batch);
      const free = batch.filter((id) => !used.has(id));
      result.kept += used.size;
      if (!free.length) continue;
      // invalidate: also clear the copies on Cloudinary's delivery servers
      const res = await cloudinary.api.delete_resources(free, { resource_type: 'image', type: 'upload', invalidate: true });
      result.deleted += Object.values(res.deleted || {}).filter((s) => s === 'deleted').length;
    } catch (error) {
      result.errors.push(`cloudinary: ${error?.message || error?.error?.message || 'delete failed'}`);
    }
  }
  return result;
};

module.exports = { deletePhotos, publicIdFromUrl, PHOTO_FIELDS };
