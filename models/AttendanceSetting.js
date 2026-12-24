const mongoose = require('mongoose');

/** One work schedule for the whole business. */
const attendanceSettingSchema = new mongoose.Schema({
  userEmail:    { type: String, required: true, unique: true },
  startTime:    { type: String, default: '09:00' },
  graceMinutes: { type: Number, default: 15 },
  workDays:     { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
  timeZone:     { type: String, default: 'Africa/Lagos' },
}, { versionKey: false });

module.exports = mongoose.model('fashiontally_attendance_settings', attendanceSettingSchema, 'fashiontally_attendance_settings');
