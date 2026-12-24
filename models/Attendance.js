const mongoose = require('mongoose');

/** One staff member's working day. No record = they did not clock in. */
const attendanceSchema = new mongoose.Schema({
  id:          { type: String, required: true, unique: true }, // "<staffId>_<date>": one per person per day
  userEmail:   { type: String, required: true },
  staffId:     { type: String, required: true },
  date:        { type: String, required: true }, // YYYY-MM-DD in the business's time zone
  clockIn:     { type: Date, required: true }, // the first clock in of the day
  clockOut:    { type: Date, default: null },  // the last clock out; empty while they are clocked in
  sessions:    { type: [{ _id: false, in: Date, out: { type: Date, default: null } }], default: [] }, // every clock in and out, in order
  lateMinutes: { type: Number, default: 0 }, // worked out when saved, so new work hours don't change old days
  edited:      { type: Boolean, default: false }, // times corrected by the business
  editedBy:    { type: String, default: '' },
}, { versionKey: false });

attendanceSchema.index({ userEmail: 1, date: 1 });
attendanceSchema.index({ staffId: 1, date: 1 });

module.exports = mongoose.model('fashiontally_attendance', attendanceSchema, 'fashiontally_attendance');
