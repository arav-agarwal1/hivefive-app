import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import {
  PUBLIC_USER_FIELDS,
  getCurrentUser,
  isValidId,
  sendError,
  shareAHive
} from '../middleware/hiveAccess.js';
import User from '../models/User.js';

const router = express.Router();

const PRIVATE_FIELDS = '-googleCalendarRefreshToken';

const optionalString = (value, max = 200) =>
  value === undefined || value === null || (typeof value === 'string' && value.length <= max);

const isHobbyList = (value) =>
  Array.isArray(value) && value.length <= 50 && value.every((h) => typeof h === 'string' && h.length <= 100);

const isPhotoUrl = (value) =>
  value === null || value === undefined || value === '' ||
  (typeof value === 'string' && value.length <= 2048 && /^https:\/\//i.test(value));

const parseDate = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

const cleanPreferences = (prefs) => {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return {};
  const out = {};
  const strList = (v) => Array.isArray(v) && v.length <= 50 && v.every((s) => typeof s === 'string' && s.length <= 100);
  if (strList(prefs.activityTypes)) out.activityTypes = prefs.activityTypes;
  if (strList(prefs.preferredTimes)) out.preferredTimes = prefs.preferredTimes;
  if (typeof prefs.maxDistance === 'number' && Number.isFinite(prefs.maxDistance)) out.maxDistance = prefs.maxDistance;
  const ns = prefs.notificationSettings;
  if (ns && typeof ns === 'object') {
    out.notificationSettings = {};
    if (typeof ns.email === 'boolean') out.notificationSettings.email = ns.email;
    if (typeof ns.push === 'boolean') out.notificationSettings.push = ns.push;
  }
  return out;
};

const validateProfileFields = (body) => {
  const { name, school, major, hobbies, resHall, hometown, profilePhoto } = body;
  if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 100)) return 'Invalid name';
  for (const [label, v] of [['school', school], ['major', major], ['resHall', resHall], ['hometown', hometown]]) {
    if (!optionalString(v)) return `Invalid ${label}`;
  }
  if (hobbies !== undefined && !isHobbyList(hobbies)) return 'Invalid hobbies';
  if (!isPhotoUrl(profilePhoto)) return 'Invalid profile photo URL';
  return null;
};

// Get current user profile (must be before /:id route)
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await User.findOne({ email: req.user.email }).select(PRIVATE_FIELDS);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(user);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch user', error);
  }
});

// Get user by ID.
// - yourself: full profile (minus calendar token)
// - someone you share a hive with: public fields only
// - anyone else: 404
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(404).json({ error: 'User not found' });
    }
    const me = await getCurrentUser(req);
    if (!me) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (me._id.toString() === req.params.id) {
      const self = await User.findById(me._id)
        .populate('hiveIDs', 'name members')
        .select(PRIVATE_FIELDS);
      return res.json(self);
    }

    if (!(await shareAHive(me._id, req.params.id))) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = await User.findById(req.params.id).select(PUBLIC_USER_FIELDS);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(user);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch user', error);
  }
});

// Create user
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { name, school, major, hobbies, resHall, hometown, birthday, profilePhoto, preferences } = req.body;

    // Validate required fields
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Name is required' });
    }
    const invalid = validateProfileFields(req.body);
    if (invalid) {
      return res.status(400).json({ error: invalid });
    }

    // Check if user already exists
    const existingUser = await User.findOne({ email: req.user.email }).select(PRIVATE_FIELDS);
    if (existingUser) {
      // Return 200 with existing user instead of 400, as this is not really an error
      return res.status(200).json({
        user: existingUser,
        message: 'User already exists'
      });
    }

    // Validate email format
    if (!req.user.email || !req.user.email.includes('@')) {
      return res.status(400).json({ error: 'Invalid email address' });
    }

    const parsedBirthday = parseDate(birthday) ?? null;

    const user = new User({
      name: name.trim(),
      email: req.user.email.toLowerCase().trim(),
      school: school || '',
      major: major || '',
      hobbies: Array.isArray(hobbies) ? hobbies : [],
      resHall: resHall || '',
      hometown: hometown || '',
      birthday: parsedBirthday,
      profilePhoto: profilePhoto || null,
      preferences: cleanPreferences(preferences)
    });

    await user.save();
    const created = user.toObject();
    delete created.googleCalendarRefreshToken;
    res.status(201).json(created);
  } catch (error) {
    // Handle duplicate key error (email already exists)
    if (error.code === 11000) {
      const existingUser = await User.findOne({ email: req.user.email }).select(PRIVATE_FIELDS);
      if (existingUser) {
        return res.status(200).json({
          user: existingUser,
          message: 'User already exists'
        });
      }
    }

    if (error.name === 'ValidationError') {
      return sendError(res, 400, 'Invalid profile data', error);
    }

    sendError(res, 400, 'Failed to create user', error);
  }
});

// Update user (self only)
router.put('/:id', authenticateToken, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Verify ownership
    if (user.email !== req.user.email?.toLowerCase()) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    const invalid = validateProfileFields(req.body);
    if (invalid) {
      return res.status(400).json({ error: invalid });
    }

    // Update allowed fields
    const { name, school, major, hobbies, resHall, hometown, birthday, profilePhoto } = req.body;

    if (name !== undefined) user.name = name.trim();
    if (school !== undefined) user.school = school;
    if (major !== undefined) user.major = major;
    if (hobbies !== undefined) user.hobbies = hobbies;
    if (resHall !== undefined) user.resHall = resHall;
    if (hometown !== undefined) user.hometown = hometown;
    if (birthday !== undefined) {
      const parsed = parseDate(birthday);
      if (parsed === undefined) {
        return res.status(400).json({ error: 'Invalid birthday' });
      }
      user.birthday = parsed;
    }
    if (profilePhoto !== undefined) user.profilePhoto = profilePhoto;

    await user.save();
    const updated = user.toObject();
    delete updated.googleCalendarRefreshToken;
    res.json(updated);
  } catch (error) {
    sendError(res, 400, 'Failed to update user', error);
  }
});

export default router;
