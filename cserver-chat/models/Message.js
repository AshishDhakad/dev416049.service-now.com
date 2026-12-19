const mongoose = require('mongoose');

const fileSchema = new mongoose.Schema(
  {
    url: String,
    name: String,
    kind: { type: String, enum: ['image', 'pdf', 'other'], default: 'other' },
    mime: String,
    size: Number,
    publicId: String,
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    sender: { type: String, required: true, index: true },
    to: { type: String, default: null, index: true }, // null = general chat, otherwise a username (personal chat)
    text: { type: String, default: '', maxlength: 2000 },
    file: { type: fileSchema, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

messageSchema.index({ 'file.kind': 1, createdAt: -1 });

module.exports = mongoose.model('Message', messageSchema);
