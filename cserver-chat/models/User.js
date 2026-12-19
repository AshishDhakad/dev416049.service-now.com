const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true, minlength: 2, maxlength: 30 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', userSchema);
