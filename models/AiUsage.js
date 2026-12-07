const mongoose = require('mongoose');

/** Assistant use per person per day (UTC) — for daily limits and the admin cost view. */
const aiUsageSchema = new mongoose.Schema(
  {
    actorEmail: { type: String, required: true },
    userEmail:  { type: String, default: '' }, // business owner
    day:        { type: String, required: true }, // YYYY-MM-DD
    messages:   { type: Number, default: 0 },
    tokensIn:   { type: Number, default: 0 },
    tokensOut:  { type: Number, default: 0 },
    cost:       { type: Number, default: 0 }, // US dollars
  },
  { versionKey: false }
);
aiUsageSchema.index({ actorEmail: 1, day: 1 }, { unique: true });
aiUsageSchema.index({ day: 1 });

module.exports = mongoose.model('AiUsage', aiUsageSchema);
