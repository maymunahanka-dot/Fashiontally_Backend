const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    userId: { type: String, default: '' },
    email: { type: String, required: true },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
    plantype: { type: String, default: '' },
    planPrice: { type: Number, default: 0 },
    billingCycle: { type: String, enum: ['monthly', 'yearly'], default: 'monthly' },
    status: { type: String, default: '' },
    gateway: { type: String, default: '' },
    paymentLink: { type: String, default: '' },
    transactionId: { type: String, default: '' },
    providerTransactionId: { type: String, default: '', index: true },
    paidAt: { type: String, default: '' },
    // Payments an admin records by hand (gateway 'manual'): how it was paid, a note, and who recorded it
    paymentMethod: { type: String, default: '' },
    note: { type: String, default: '' },
    recordedBy: { type: String, default: '' },
    paymentBatch: { type: String, default: '' }, // set when recorded with others in one bulk action
    createdAt: { type: String, default: () => new Date().toISOString() },
    updatedAt: { type: String, default: () => new Date().toISOString() },
});

module.exports = mongoose.model('fashiontally_payments', paymentSchema);
