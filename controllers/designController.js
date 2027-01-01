const Design = require('../models/Design');
const cloudinary = require('../config/cloudinary');

const uploadImageToCloudinary = (buffer) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: process.env.CLOUDINARY_UPLOAD_FOLDER || 'designs', resource_type: 'image' },
      (error, result) => { if (error) reject(error); else resolve(result.secure_url); }
    );
    stream.end(buffer);
  });
};

const MAX_IMAGES = 3;

/**
 * The photos a design should have; the first is the cover (imageUrl).
 * Newer apps send `images`: links to keep, with "new" where each uploaded file goes.
 * Older apps know one photo only: theirs replaces the cover and the other photos stay.
 * undefined = the photos were not touched.
 */
const pickImages = async (data, files = {}, old) => {
  const uploads = [...(files.image || []), ...(files.images || [])];
  const sent = Array.isArray(data.images) ? data.images.filter((u) => u && typeof u === 'string') : null;
  const isList = sent && (files.images?.length || (sent.length ? !files.image : !data.imageUrl && !files.image));
  if (!isList && !uploads.length && data.imageUrl === undefined) return undefined;

  const kept = isList ? sent.filter((u) => u !== 'new') : [];
  if (isList && kept.length + uploads.length > MAX_IMAGES) {
    throw Object.assign(new Error(`You can add up to ${MAX_IMAGES} photos`), { status: 400 });
  }
  const urls = await Promise.all(uploads.map((f) => uploadImageToCloudinary(f.buffer)));
  let list;
  if (isList) {
    list = sent.map((u) => (u === 'new' ? urls.shift() : u)).concat(urls);
  } else {
    const before = old?.images?.length ? old.images : [old?.imageUrl];
    list = [urls[0] || data.imageUrl, ...before.filter((u) => u !== (old?.imageUrl || before[0]))];
  }
  return [...new Set(list.filter(Boolean))].slice(0, MAX_IMAGES);
};

const createDesign = async (req, res) => {
  try {
    const data = JSON.parse(req.body.data || '{}');
    const userEmail = req.effectiveEmail;

    const images = (await pickImages(data, req.files)) || [];

    const newDesign = new Design({
      ...data,
      type: data.type || 'design',   // preserve type from client, default to "design"
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      userEmail,
      imageUrl: images[0] || '',
      images,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await newDesign.save();
    res.status(201).json({ success: true, message: 'Design created successfully', data: newDesign });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
};

const deleteDesign = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Design.findOneAndDelete({ id });
    if (!deleted) return res.status(404).json({ success: false, error: 'Design not found' });
    res.json({ success: true, message: 'Design deleted successfully', data: deleted });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const editDesign = async (req, res) => {
  try {
    const { id } = req.params;
    const data = JSON.parse(req.body.data || '{}');

    const { images: _images, imageUrl: _imageUrl, ...fields } = data;
    const old = await Design.findOne({ id });
    if (!old) return res.status(404).json({ success: false, error: 'Design not found' });
    const images = await pickImages(data, req.files, old);

    const updatePayload = {
      ...fields,
      updatedAt: new Date().toISOString(),
    };
    if (images) {
      updatePayload.imageUrl = images[0] || '';
      updatePayload.images = images;
    }

    const updated = await Design.findOneAndUpdate(
      { id },
      { $set: updatePayload },
      { new: true }
    );
    if (!updated) return res.status(404).json({ success: false, error: 'Design not found' });
    res.json({ success: true, message: 'Design updated successfully', data: updated });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
};

const getDesign = async (req, res) => {
  try {
    const { id } = req.params;
    const design = await Design.findOne({ id });
    if (!design) return res.status(404).json({ success: false, error: 'Design not found' });
    res.json({ success: true, data: design });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

const getDesignByEmail = async (req, res) => {
  try {
    const email = req.effectiveEmail;
    const { type } = req.query;

    console.log('🎨 getDesignByEmail called');
    console.log('  email:', email);
    console.log('  ?type query param:', type);

    let filter;
    if (type === 'order') {
      filter = { userEmail: email, $or: [{ type: 'order' }, { type: { $exists: false } }, { type: null }] };
    } else if (type === 'design') {
      filter = { userEmail: email, type: { $ne: 'order' } };
    } else {
      filter = { userEmail: email };
    }

    console.log('  MongoDB filter:', JSON.stringify(filter));

    const designs = await Design.find(filter).sort({ createdAt: -1 });

    console.log(`  Total records returned: ${designs.length}`);
    designs.forEach((d, i) => {
      console.log(`  [${i}] id: ${d.id} | type: "${d.type}" | name: "${d.name}"`);
    });

    res.json({ success: true, data: designs });
  } catch (error) {
    console.error('❌ Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

module.exports = { MAX_IMAGES, createDesign, deleteDesign, editDesign, getDesign, getDesignByEmail };
