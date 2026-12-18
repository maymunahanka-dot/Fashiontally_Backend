const mongoose = require('mongoose');

const systemSettingSchema = new mongoose.Schema({
    id:                   { type: String, required: true, unique: true },
    updatedBy:            { type: String, default: '' },
    subscriptionsEnabled: { type: Boolean, default: true },
    // AI credits per plan, set from the admin AI page (only on the "ai-credits" row)
    aiCredits:            { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Daily email split { admin, auto }, set from the admin Email page (only on the "email-limits" row)
    emailLimits:          { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Force update fields
    forceUpdate:          { type: Boolean, default: false },
    minimumVersion:       { type: String, default: '1.0.0' },
    updateMessage:        { type: String, default: 'A new version is available. Please update the app to continue.' },
    storeUrlAndroid:      { type: String, default: '' },
    storeUrlIos:          { type: String, default: '' },
    updatedAt:            { type: String, default: () => new Date().toISOString() },
});

module.exports = mongoose.model('fashiontally_system_settings', systemSettingSchema);
