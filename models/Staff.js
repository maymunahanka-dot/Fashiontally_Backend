const mongoose = require('mongoose');

/**
 * A person who works for the business (tailor, apprentice, cutter, sales...).
 * Not an app login: team members who use the app are in SubAdmin, and the login for
 * clocking in and out is in StaffLogin. A staff record can point to a team member
 * with teamMemberEmail.
 * Pay and bank details are only ever shown to the owner (see staffController).
 */
const staffSchema = new mongoose.Schema({
  id:             { type: String, required: true, unique: true },
  userEmail:      { type: String, required: true, index: true }, // the business owner
  name:           { type: String, required: true },
  phone:          { type: String, default: '' },
  email:          { type: String, default: '' },
  photoUrl:       { type: String, default: '' },
  address:        { type: String, default: '' },
  jobTitle:       { type: String, default: '' },
  startDate:      { type: String, default: '' }, // YYYY-MM-DD
  workStart:      { type: String, default: '' }, // HH:MM; empty = the work hours set for everyone
  workEnd:        { type: String, default: '' },
  status:         { type: String, enum: ['Active', 'On leave', 'Left'], default: 'Active' },
  // Kept by the server when the status changes, so past days count correctly in attendance
  leaves:         { type: [{ _id: false, from: String, to: { type: String, default: '' } }], default: [] }, // back at work on "to"
  leftOn:         { type: String, default: '' },
  // Pay (owner only)
  payType:        { type: String, enum: ['monthly', 'weekly', 'per_piece'], default: 'monthly' },
  payAmount:      { type: Number, default: 0 }, // per month, per week, or per piece
  bankName:       { type: String, default: '' },
  accountNumber:  { type: String, default: '' },
  accountName:    { type: String, default: '' },
  // Emergency contact
  nextOfKinName:  { type: String, default: '' },
  nextOfKinPhone: { type: String, default: '' },
  teamMemberEmail:{ type: String, default: '' },
  notes:          { type: String, default: '' },
  createdAt:      { type: String, default: () => new Date().toISOString() },
  updatedAt:      { type: String, default: () => new Date().toISOString() },
});

module.exports = mongoose.model('fashiontally_staff', staffSchema, 'fashiontally_staff');
