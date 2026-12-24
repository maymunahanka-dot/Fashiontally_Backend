const mongoose = require('mongoose');

/**
 * A staff member's own login, for clocking in and out only (see staffClockController).
 * Kept apart from the staff record so the code can never slip into a staff list.
 * It is not an app login: AuthUser / SubAdmin are not involved.
 */
const staffLoginSchema = new mongoose.Schema({
  staffId:     { type: String, required: true, unique: true },
  userEmail:   { type: String, required: true, index: true }, // the business owner
  username:    { type: String, required: true, unique: true }, // small letters; unique across all businesses
  codeHash:    { type: String, required: true },
  enabled:     { type: Boolean, default: true },
  offs:        { type: [{ _id: false, from: String, to: { type: String, default: '' } }], default: [] }, // days it was turned off: not absences
  version:     { type: Number, default: 1 },  // goes up to sign the person out everywhere
  failed:      { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },
  since:       { type: String, required: true }, // YYYY-MM-DD: attendance counts from here
  lastLoginAt: { type: String, default: '' },
}, { versionKey: false });

module.exports = mongoose.model('fashiontally_staff_logins', staffLoginSchema, 'fashiontally_staff_logins');
