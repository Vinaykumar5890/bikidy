require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(cors());

const MONGO = 'mongodb+srv://socialmedia:KKliSsqlsIi21GDI@cluster0.fv2hjsb.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0';
const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';

// Connect
mongoose.connect(MONGO, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(()=> console.log('Mongo connected'))
  .catch(err => console.error(err));

// Schemas
const UserSchema = new mongoose.Schema({
  username: { type: String, unique: true },
  name: String,
  email: { type: String, unique: true },
  password: String,
  bio: String,
  avatar: String, // base64 or URL
  followers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  following: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
}, { timestamps: true });

const CommentSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  text: String,
}, { timestamps: true });

const PostSchema = new mongoose.Schema({
  author: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  text: String,
  mediaUrl: String, // image/video URL or base64
  mediaType: { type: String, enum: ['image','video','none'], default: 'none' },
  likes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  comments: [CommentSchema],
  tags: [String],
}, { timestamps: true });

const User = mongoose.model('User', UserSchema);
const Post = mongoose.model('Post', PostSchema);

// Helpers
function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.id;
    next();
  } catch (e) {
    return res.status(401).json({ message: 'Invalid token' });
  }
}

// Routes
app.post('/api/register', async (req, res) => {
  const { username, name, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ message: 'Missing fields' });
  const hashed = await bcrypt.hash(password, 10);
  try {
    const user = await User.create({ username, name, email, password: hashed });
    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, username: user.username, name: user.name } });
  } catch (e) {
    console.error(e);
    res.status(400).json({ message: 'Registration failed', error: e.message });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  if (!user) return res.status(400).json({ message: 'Invalid credentials' });
  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(400).json({ message: 'Invalid credentials' });
  const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user._id, username: user.username, name: user.name } });
});

// Get current user
app.get('/api/me', authMiddleware, async (req, res) => {
  const user = await User.findById(req.userId).select('-password');
  res.json(user);
});

// Create Post
app.post('/api/posts', authMiddleware, async (req, res) => {
  const { text, mediaUrl, mediaType, tags } = req.body;
  const post = await Post.create({ author: req.userId, text, mediaUrl, mediaType: mediaType || 'none', tags: tags || [] });
  const full = await Post.findById(post._id).populate('author', 'username name avatar');
  res.json(full);
});

// Feed: all posts (basic) - could be improved with follow-based feed
app.get('/api/posts', authMiddleware, async (req, res) => {
  const posts = await Post.find().sort({ createdAt: -1 }).populate('author', 'username name avatar');
  res.json(posts);
});

// Like / Unlike
app.post('/api/posts/:id/like', authMiddleware, async (req, res) => {
  const post = await Post.findById(req.params.id);
  if (!post) return res.status(404).json({ message: 'Not found' });
  const idx = post.likes.indexOf(req.userId);
  if (idx === -1) post.likes.push(req.userId);
  else post.likes.splice(idx, 1);
  await post.save();
  const full = await Post.findById(post._id).populate('author', 'username name avatar');
  res.json(full);
});

// Comment
app.post('/api/posts/:id/comment', authMiddleware, async (req, res) => {
  const post = await Post.findById(req.params.id);
  if (!post) return res.status(404).json({ message: 'Not found' });
  post.comments.push({ user: req.userId, text: req.body.text });
  await post.save();
  const full = await Post.findById(post._id).populate('author', 'username name avatar').populate('comments.user', 'username name');
  res.json(full);
});

// Follow/Unfollow
app.post('/api/users/:id/follow', authMiddleware, async (req, res) => {
  const me = await User.findById(req.userId);
  const other = await User.findById(req.params.id);
  if (!other) return res.status(404).json({ message: 'User not found' });
  const idx = me.following.indexOf(other._id);
  if (idx === -1) {
    me.following.push(other._id);
    other.followers.push(me._id);
  } else {
    me.following.splice(idx, 1);
    other.followers = other.followers.filter(f => !f.equals(me._id));
  }
  await me.save();
  await other.save();
  res.json({ following: me.following, followers: other.followers });
});

// Get profile + user's posts
app.get('/api/users/:id', authMiddleware, async (req, res) => {
  const user = await User.findById(req.params.id).select('-password');
  const posts = await Post.find({ author: user._id }).sort({ createdAt: -1 });
  res.json({ user, posts });
});

// Search posts by tag or text
app.get('/api/search', authMiddleware, async (req, res) => {
  const q = req.query.q || '';
  const posts = await Post.find({ $or: [ { text: new RegExp(q, 'i') }, { tags: q } ] }).limit(50).populate('author', 'username name');
  res.json(posts);
});

// Delete post
app.delete('/api/posts/:id', authMiddleware, async (req, res) => {
  const post = await Post.findById(req.params.id);
  if (!post) return res.status(404).json({ message: 'Not found' });
  if (!post.author.equals(req.userId)) return res.status(403).json({ message: 'Not allowed' });
  await post.remove();
  res.json({ message: 'Deleted' });
});

// Start server
const PORT = process.env.PORT || 4000;
app.listen(PORT, ()=> console.log('Server running on', PORT));