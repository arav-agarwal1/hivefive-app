import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import {
  PUBLIC_USER_FIELDS,
  getCurrentUser,
  isHiveAdmin,
  loadHiveForMember,
  requireHiveMember,
  sendError
} from '../middleware/hiveAccess.js';
import Hive from '../models/Hive.js';
import User from '../models/User.js';

const router = express.Router();

const ACTIVITY_FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'spontaneous'];
const MAX_MEMBER_EMAILS = 50;

const isEmail = (value) => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value);
const normalizeEmail = (value) => value.trim().toLowerCase();

// Whitelist hive settings: only known keys with the right types are kept.
const cleanSettings = (settings) => {
  const cleaned = {};
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return cleaned;
  if (typeof settings.autoPlanEvents === 'boolean') cleaned.autoPlanEvents = settings.autoPlanEvents;
  if (typeof settings.requireAllAccept === 'boolean') cleaned.requireAllAccept = settings.requireAllAccept;
  const loc = settings.defaultLocation;
  if (loc && typeof loc === 'object') {
    const coords = loc.coordinates;
    if (Array.isArray(coords) && coords.length === 2 && coords.every((c) => typeof c === 'number' && Number.isFinite(c))) {
      cleaned.defaultLocation = { type: 'Point', coordinates: [coords[0], coords[1]] };
    }
  }
  return cleaned;
};

const populateHive = (hiveId) => Hive.findById(hiveId).populate('members', PUBLIC_USER_FIELDS);

// Get all hives for current user
router.get('/', authenticateToken, async (req, res) => {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const hives = await Hive.find({ members: user._id }).populate('members', PUBLIC_USER_FIELDS);
    res.json(hives);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch hives', error);
  }
});

// Get hive by ID (members only)
router.get('/:id', authenticateToken, requireHiveMember('id'), async (req, res) => {
  try {
    const hive = await populateHive(req.hiveContext.hive._id);
    res.json(hive);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch hive', error);
  }
});

// Create hive
router.post('/', authenticateToken, async (req, res) => {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const { name, memberEmails, activityFrequency, settings } = req.body;

    if (typeof name !== 'string' || !name.trim() || name.length > 100) {
      return res.status(400).json({ error: 'Hive name is required (max 100 characters)' });
    }
    if (activityFrequency !== undefined && !ACTIVITY_FREQUENCIES.includes(activityFrequency)) {
      return res.status(400).json({ error: 'Invalid activity frequency' });
    }
    if (memberEmails !== undefined &&
        (!Array.isArray(memberEmails) || memberEmails.length > MAX_MEMBER_EMAILS || !memberEmails.every(isEmail))) {
      return res.status(400).json({ error: 'memberEmails must be a list of email addresses' });
    }

    // Get member IDs
    const memberIds = [user._id];
    if (memberEmails && memberEmails.length > 0) {
      const emails = [...new Set(memberEmails.map(normalizeEmail))];
      const members = await User.find({ email: { $in: emails } }).select('_id');
      for (const m of members) {
        if (!memberIds.some((id) => id.toString() === m._id.toString())) memberIds.push(m._id);
      }
    }

    const hive = new Hive({
      name: name.trim(),
      members: memberIds,
      createdBy: user._id,
      activityFrequency: activityFrequency || 'weekly',
      settings: cleanSettings(settings)
    });

    await hive.save();

    // Update users' hiveIDs
    await User.updateMany(
      { _id: { $in: memberIds } },
      { $addToSet: { hiveIDs: hive._id } }
    );

    res.status(201).json(await populateHive(hive._id));
  } catch (error) {
    if (error.name === 'ValidationError') {
      return sendError(res, 400, 'Invalid hive data (a hive needs at least 2 registered members)', error);
    }
    sendError(res, 500, 'Failed to create hive', error);
  }
});

// Update hive. Any member may rename it or change the frequency; only the
// creator may change settings.
router.put('/:id', authenticateToken, requireHiveMember('id'), async (req, res) => {
  try {
    const { user, hive } = req.hiveContext;
    const { name, activityFrequency, settings } = req.body;

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.length > 100) {
        return res.status(400).json({ error: 'Hive name cannot be empty (max 100 characters)' });
      }
      hive.name = name.trim();
    }

    if (activityFrequency !== undefined) {
      if (!ACTIVITY_FREQUENCIES.includes(activityFrequency)) {
        return res.status(400).json({ error: 'Invalid activity frequency' });
      }
      hive.activityFrequency = activityFrequency;
    }

    if (settings !== undefined) {
      if (!isHiveAdmin(hive, user._id)) {
        return res.status(403).json({ error: 'Only the hive creator can change hive settings' });
      }
      const cleaned = cleanSettings(settings);
      for (const [key, value] of Object.entries(cleaned)) {
        hive.set(`settings.${key}`, value);
      }
    }

    await hive.save();
    res.json(await populateHive(hive._id));
  } catch (error) {
    sendError(res, 400, 'Failed to update hive', error);
  }
});

// Add member to hive (hive creator only)
router.post('/:id/members', authenticateToken, async (req, res) => {
  try {
    const { email } = req.body;
    if (!isEmail(email)) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }

    const ctx = await loadHiveForMember(req, res, req.params.id, { requireAdmin: true });
    if (!ctx) return;
    const { hive } = ctx;

    const newMember = await User.findOne({ email: normalizeEmail(email) });
    if (!newMember) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (hive.members.some((id) => id.toString() === newMember._id.toString())) {
      return res.status(400).json({ error: 'User already in hive' });
    }

    hive.members.push(newMember._id);
    await hive.save();

    await User.updateOne({ _id: newMember._id }, { $addToSet: { hiveIDs: hive._id } });

    res.json(await populateHive(hive._id));
  } catch (error) {
    sendError(res, 400, 'Failed to add member', error);
  }
});

// Remove member from hive (leave hive)
router.delete('/:id/members/me', authenticateToken, requireHiveMember('id'), async (req, res) => {
  try {
    const { user, hive } = req.hiveContext;

    hive.members = hive.members.filter((memberId) => memberId.toString() !== user._id.toString());
    await hive.save();

    await User.updateOne({ _id: user._id }, { $pull: { hiveIDs: hive._id } });

    res.json({ message: 'Successfully left hive' });
  } catch (error) {
    if (error.name === 'ValidationError') {
      return sendError(res, 400, 'A hive needs at least 2 members', error);
    }
    sendError(res, 400, 'Failed to leave hive', error);
  }
});

export default router;
