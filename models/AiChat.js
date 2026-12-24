const mongoose = require('mongoose');

/**
 * One assistant chat ("chat room"). Only the final texts are stored, not tool data.
 * When a chat gets long it is closed and a new one starts, carrying `summary` over.
 */
const aiChatSchema = new mongoose.Schema(
  {
    id:            { type: String, required: true, unique: true },
    userEmail:     { type: String, required: true, index: true }, // business owner (whose data)
    actorEmail:    { type: String, required: true, index: true }, // person chatting (owner or team member)
    closed:        { type: Boolean, default: false },
    summary:       { type: String, default: '' },   // short memory of older messages
    summarizedUpTo:{ type: Number, default: 0 },    // messages[0..n) are covered by summary
    photos:        { type: [String], default: [] }, // links of photos sent in this chat; "photo 1" = photos[0]
    messages: [{
      _id: false,
      role:    { type: String, enum: ['user', 'assistant'] },
      content: { type: String, default: '' },
      at:      { type: String, default: () => new Date().toISOString() },
      images:  { type: [String], default: undefined }, // photos sent with this message (links)
      // Draft changes the AI prepared (create/edit cards the person confirms or cancels)
      actions: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    }],
    tokensIn:  { type: Number, default: 0 },
    lastTokensIn: { type: Number, default: 0 }, // size of the last request sent to the AI
    tokensOut: { type: Number, default: 0 },
    cost:      { type: Number, default: 0 }, // US dollars
    createdAt: { type: String, default: () => new Date().toISOString() },
    updatedAt: { type: String, default: () => new Date().toISOString() },
  },
  { versionKey: false }
);

module.exports = mongoose.model('AiChat', aiChatSchema);
