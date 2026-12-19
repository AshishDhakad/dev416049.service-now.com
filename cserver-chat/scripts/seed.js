// Usage: npm run seed -- alice bob carol
// Only users that exist in the database can log in.
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');
const DEFAULT_USERS = require('../defaultUsers');

(async () => {
  const names = process.argv.slice(2).map((n) => n.trim().toLowerCase()).filter(Boolean);
  const list = [...new Set([...DEFAULT_USERS, ...names])];
  try {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/cserver_chat');
    for (const username of list) {
      if (!/^[a-z0-9_.-]{2,30}$/.test(username)) {
        console.log(`skipped "${username}" (2-30 chars: letters, numbers, _ . -)`);
        continue;
      }
      await User.updateOne({ username }, { $setOnInsert: { username } }, { upsert: true });
      console.log(`user ready: ${username}`);
    }
  } catch (err) {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
})();
