require('dotenv').config();
const path = require('path');
const http = require('http');
const { Readable } = require('stream');
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const cloudinary = require('cloudinary').v2;
const { Server } = require('socket.io');

const User = require('./models/User');
const Message = require('./models/Message');
const DEFAULT_USERS = require('./defaultUsers');

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/cserver_chat';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const MAX_FILE_MB = 10;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

app.get(['/business-rule', '/business-rule/'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'business-rule.html')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 1 } });

/* ---------- helpers ---------- */
const USERNAME_RE = /^[a-z0-9_.-]{2,30}$/;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function dbReady(req, res, next) {
  if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Database is not connected yet. Try again in a moment.' });
  next();
}

const auth = wrap(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    const { username } = jwt.verify(token, JWT_SECRET);
    const user = await User.findOne({ username }).lean();
    if (!user) return res.status(401).json({ error: 'User no longer exists.' });
    req.username = user.username;
    next();
  } catch {
    res.status(401).json({ error: 'Session expired. Please enter your user name again.' });
  }
});

// Sends a message to the right people: everyone (general) or just the two people (personal).
function deliver(msg) {
  const o = msg.toJSON();
  if (!o.to) io.emit('message', o);
  else io.to('user:' + o.to).to('user:' + o.sender).emit('pmessage', o);
}

async function resolveRecipient(raw, self) {
  if (raw === undefined || raw === null || raw === '' || raw === 'general') return { to: null };
  if (typeof raw !== 'string') return { error: 'Invalid recipient.' };
  const to = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(to)) return { error: 'Invalid recipient.' };
  if (to === self) return { error: "You can't message yourself." };
  const user = await User.findOne({ username: to }).lean();
  if (!user) return { error: 'That user does not exist.' };
  return { to };
}

function kindOf(mime = '') {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  return 'other';
}

function uploadToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({ folder: 'cserver-chat', resource_type: 'auto' }, (err, result) =>
      err ? reject(err) : resolve(result)
    );
    stream.end(buffer);
  });
}

/* ---------- REST API ---------- */
app.post('/api/login', dbReady, wrap(async (req, res) => {
  const raw = req.body && req.body.username;
  if (typeof raw !== 'string') return res.status(400).json({ error: 'Enter a user name.' });
  const username = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'User names use 2-30 letters, numbers, dots, dashes or underscores.' });

  const user = await User.findOne({ username }).lean();
  if (!user) return res.status(404).json({ error: `No user named "${username}". Check the spelling and try again.` });

  const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, username });
}));

app.get('/api/me', dbReady, auth, (req, res) => res.json({ username: req.username }));

app.get('/api/messages', dbReady, auth, wrap(async (req, res) => {
  const msgs = await Message.find({ to: null }).sort({ createdAt: -1 }).limit(200).lean();
  res.json(msgs.reverse());
}));

app.get('/api/files', dbReady, auth, wrap(async (req, res) => {
  const kind = req.query.kind === 'pdf' ? 'pdf' : 'image';
  const msgs = await Message.find({ 'file.kind': kind, to: null }).sort({ createdAt: -1 }).limit(200).lean();
  res.json(msgs);
}));

app.post('/api/upload', dbReady, auth, upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received.' });
  const text = typeof req.body.text === 'string' ? req.body.text.trim().slice(0, 2000) : '';
  const rcpt = await resolveRecipient(req.body.to, req.username);
  if (rcpt.error) return res.status(400).json({ error: rcpt.error });

  let result;
  try {
    result = await uploadToCloudinary(req.file.buffer);
  } catch (err) {
    console.error('Cloudinary error:', err.message);
    return res.status(502).json({ error: 'File storage rejected the upload. Check the Cloudinary settings.' });
  }

  const msg = await Message.create({
    sender: req.username,
    to: rcpt.to,
    text,
    file: {
      url: result.secure_url,
      name: req.file.originalname,
      kind: kindOf(req.file.mimetype),
      mime: req.file.mimetype,
      size: req.file.size,
      publicId: result.public_id,
    },
  });
  deliver(msg);
  res.json({ ok: true });
}));

app.get('/api/users', dbReady, auth, wrap(async (req, res) => {
  const list = await User.find({}, 'username').sort({ username: 1 }).lean();
  res.json(list.map((u) => u.username).filter((n) => n !== req.username));
}));

app.get('/api/dm/:user', dbReady, auth, wrap(async (req, res) => {
  const other = String(req.params.user || '').toLowerCase();
  if (!USERNAME_RE.test(other)) return res.status(400).json({ error: 'Invalid user.' });
  if (!(await User.exists({ username: other }))) return res.status(404).json({ error: 'That user does not exist.' });
  const msgs = await Message.find({
    $or: [{ sender: req.username, to: other }, { sender: other, to: req.username }],
  }).sort({ createdAt: -1 }).limit(200).lean();
  res.json(msgs.reverse());
}));

app.get('/api/download/:id', dbReady, auth, wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid file.' });
  const msg = await Message.findById(req.params.id).lean();
  if (!msg || !msg.file || !msg.file.url) return res.status(404).json({ error: 'File not found.' });
  if (msg.to && msg.to !== req.username && msg.sender !== req.username) return res.status(404).json({ error: 'File not found.' });

  let upstream;
  try {
    upstream = await fetch(msg.file.url);
  } catch {
    return res.status(502).json({ error: 'Could not reach file storage.' });
  }
  if (!upstream.ok || !upstream.body) return res.status(502).json({ error: 'File storage returned an error.' });

  const name = msg.file.name || 'download';
  res.setHeader('Content-Type', msg.file.mime || upstream.headers.get('content-type') || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e"\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

/* ---------- error handler (never crashes the server) ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? `File is too large. Maximum is ${MAX_FILE_MB} MB.` : 'Upload failed.';
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  console.error('Unhandled route error:', err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

/* ---------- Socket.io ---------- */
const online = new Map(); // username -> connection count

io.use(async (socket, next) => {
  try {
    const { username } = jwt.verify(socket.handshake.auth && socket.handshake.auth.token, JWT_SECRET);
    const user = await User.findOne({ username }).lean();
    if (!user) return next(new Error('unauthorized'));
    socket.data.username = user.username;
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

const broadcastOnline = () => io.emit('online', [...online.keys()].sort());

io.on('connection', (socket) => {
  const name = socket.data.username;
  socket.join('user:' + name);
  online.set(name, (online.get(name) || 0) + 1);
  broadcastOnline();

  socket.on('message', async (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const text = payload && typeof payload.text === 'string' ? payload.text.trim() : '';
      if (!text) return reply({ error: 'Message is empty.' });
      if (text.length > 2000) return reply({ error: 'Message is too long (2000 characters max).' });
      const msg = await Message.create({ sender: name, text });
      io.emit('message', msg.toJSON());
      reply({ ok: true });
    } catch (err) {
      console.error('Socket message error:', err.message);
      reply({ error: 'Message could not be sent. Try again.' });
    }
  });

  socket.on('dm', async (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const text = payload && typeof payload.text === 'string' ? payload.text.trim() : '';
      if (!text) return reply({ error: 'Message is empty.' });
      if (text.length > 2000) return reply({ error: 'Message is too long (2000 characters max).' });
      const r = await resolveRecipient(payload ? payload.to : null, name);
      if (r.error || !r.to) return reply({ error: r.error || 'Choose a user first.' });
      const msg = await Message.create({ sender: name, to: r.to, text });
      deliver(msg);
      reply({ ok: true });
    } catch (err) {
      console.error('Socket dm error:', err.message);
      reply({ error: 'Message could not be sent. Try again.' });
    }
  });

  socket.on('error', (err) => console.error('Socket error:', err.message));

  socket.on('disconnect', () => {
    const left = (online.get(name) || 1) - 1;
    if (left <= 0) online.delete(name);
    else online.set(name, left);
    broadcastOnline();
  });
});

/* ---------- start ---------- */
process.on('unhandledRejection', (r) => console.error('Unhandled rejection:', r));
process.on('uncaughtException', (e) => console.error('Uncaught exception:', e));

async function ensureDefaultUsers() {
  try {
    for (const username of DEFAULT_USERS) {
      await User.updateOne({ username }, { $setOnInsert: { username } }, { upsert: true });
    }
    console.log('Default users ready: ' + DEFAULT_USERS.join(', '));
  } catch (err) {
    console.error('Could not create default users:', err.message);
  }
}

async function connectDb() {
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    console.log('MongoDB connected');
    await ensureDefaultUsers();
  } catch (err) {
    console.error('MongoDB connection failed, retrying in 5s:', err.message);
    setTimeout(connectDb, 5000);
  }
}

server.listen(PORT, () => console.log(`CServer chat running on http://localhost:${PORT}`));
connectDb();
