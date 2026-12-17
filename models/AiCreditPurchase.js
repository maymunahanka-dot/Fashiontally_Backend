const mongoose = require('mongoose');

/** One paid AI credit pack. The unique reference stops the same payment being used twice. */
const aiCreditPurchaseSchema = new mongoose.Schema(
  {
    reference:  { type: String, required: true, unique: true }, // tx_ref (Flutterwave) / reference (Paystack)
    providerId: { type: String, default: '' },
    gateway:    { type: String, enum: ['flutterwave', 'paystack'], required: true },
    ownerEmail: { type: String, required: true },
    payerEmail: { type: String, default: '' },
    pack:       { type: String, required: true },
    credits:    { type: Number, required: true },
    amount:     { type: Number, required: true }, // Naira actually paid
    currency:   { type: String, default: 'NGN' },
    paidAt:     { type: String, default: '' },
    createdAt:  { type: String, default: () => new Date().toISOString() },
  },
  { versionKey: false }
);
aiCreditPurchaseSchema.index({ ownerEmail: 1, createdAt: -1 });

module.exports = mongoose.model('AiCreditPurchase', aiCreditPurchaseSchema);
