const mongoose = require('mongoose');

/** Points given for one payment. `sourceIds`: "invoice:<id>" and/or "order:<id>". See services/loyaltyLink.js */
const awardSchema = new mongoose.Schema({
    key: String,
    sourceIds: [String],
    amount: Number,
    points: Number,
    date: String,
}, { _id: false });

const loyaltyMemberSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    tailorId: { type: String, required: true },
    name: { type: String, default: '' },
    email: { type: String, default: '' },
    level: { type: String, default: '' },
    points: { type: Number, default: 0 },
    totalSpent: { type: Number, default: 0 },
    awards: { type: [awardSchema], default: [] },
    lastActivity: { type: String, default: '' },
    createdAt: { type: String, default: () => new Date().toISOString() },
    updatedAt: { type: String, default: () => new Date().toISOString() },
});

module.exports = mongoose.model('LoyaltyMember', loyaltyMemberSchema, 'loyaltyMembers');
