const mongoose = require('mongoose');

/**
 * AI credits of one business (the owner's account; team members share it).
 * 1 credit = 1 message to the assistant.
 *   - Plan credits: given each month by the plan, unused ones don't carry over.
 *   - Bought credits: from credit packs, never expire, used after the plan credits.
 */
const aiCreditsSchema = new mongoose.Schema(
  {
    ownerEmail:  { type: String, required: true, unique: true },
    periodStart: { type: String, default: '' }, // ISO date the current monthly period started
    used:        { type: Number, default: 0 },  // plan credits used in this period
    bought:      { type: Number, default: 0 },  // bought credits left
    totalBought: { type: Number, default: 0 },
    updatedAt:   { type: String, default: '' },
  },
  { versionKey: false }
);

module.exports = mongoose.model('AiCredits', aiCreditsSchema);
