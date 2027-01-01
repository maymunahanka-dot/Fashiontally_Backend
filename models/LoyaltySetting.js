const mongoose = require('mongoose');

/** How one business gives loyalty points. Amounts are in Naira. */
const loyaltySettingSchema = new mongoose.Schema({
  userEmail:     { type: String, required: true, unique: true },
  ask:           { type: Boolean, default: true },   // offer points when a payment is saved
  nairaPerPoint: { type: Number, default: 1000 },
  silver:        { type: Number, default: 100000 },  // total spent to reach each level
  gold:          { type: Number, default: 500000 },
  platinum:      { type: Number, default: 1000000 },
}, { versionKey: false });

module.exports = mongoose.model('fashiontally_loyalty_settings', loyaltySettingSchema, 'fashiontally_loyalty_settings');
