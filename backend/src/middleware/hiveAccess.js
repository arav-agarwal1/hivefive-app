import mongoose from 'mongoose';
import Hive from '../models/Hive.js';
import User from '../models/User.js';

// Shared authorization helpers. Every route that touches hive-scoped data
// (hives, events, media, chat) should go through these instead of ad-hoc checks.

// Fields another hive member may see about a user. Never include email,
// birthday, hometown, calendar tokens or preferences here.
export const PUBLIC_USER_FIELDS = 'name profilePhoto major hobbies';

export const isValidId = (id) =>
  typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && /^[a-f0-9]{24}$/i.test(id);

const sameId = (a, b) => a != null && b != null && (a._id ?? a).toString() === (b._id ?? b).toString();

export const isHiveMember = (hive, userId) =>
  !!hive && Array.isArray(hive.members) && hive.members.some((m) => sameId(m, userId));

// The hive creator is its admin. Hives created before `createdBy` existed fall
// back to the first member, which is the creator in POST /hives.
export const isHiveAdmin = (hive, userId) => {
  if (!hive) return false;
  if (hive.createdBy) return sameId(hive.createdBy, userId);
  return Array.isArray(hive.members) && hive.members.length > 0 && sameId(hive.members[0], userId);
};

// Log the real error server-side and send only a generic message to the client.
export const sendError = (res, status, publicMessage, error) => {
  if (error) console.error(`${publicMessage}:`, error);
  return res.status(status).json({ error: publicMessage });
};

// Resolve the signed-in user's MongoDB record (cached per request).
export const getCurrentUser = async (req) => {
  if (req.currentUser !== undefined) return req.currentUser;
  if (!req.user || typeof req.user.email !== 'string') {
    req.currentUser = null;
    return null;
  }
  req.currentUser = await User.findOne({ email: req.user.email.toLowerCase() });
  return req.currentUser;
};

// Loads the current user and the hive and verifies membership. On failure it
// sends the response and returns null, so callers just `if (!ctx) return;`.
// Non-members get 404 so hive IDs can't be probed.
export const loadHiveForMember = async (req, res, hiveId, { requireAdmin = false } = {}) => {
  const user = await getCurrentUser(req);
  if (!user) {
    sendError(res, 404, 'User not found');
    return null;
  }
  if (!isValidId(typeof hiveId === 'string' ? hiveId : hiveId?.toString())) {
    sendError(res, 404, 'Hive not found');
    return null;
  }
  const hive = await Hive.findById(hiveId);
  if (!hive || !isHiveMember(hive, user._id)) {
    sendError(res, 404, 'Hive not found');
    return null;
  }
  if (requireAdmin && !isHiveAdmin(hive, user._id)) {
    sendError(res, 403, 'Only the hive creator can do that');
    return null;
  }
  return { user, hive };
};

// Express middleware form: checks membership of the hive named by req.params[param]
// and stores the result on req.hiveContext.
export const requireHiveMember = (param = 'hiveId', options = {}) => async (req, res, next) => {
  try {
    const ctx = await loadHiveForMember(req, res, req.params[param], options);
    if (!ctx) return;
    req.hiveContext = ctx;
    next();
  } catch (error) {
    sendError(res, 500, 'Failed to verify hive access', error);
  }
};

// True if the two users share at least one hive.
export const shareAHive = async (userIdA, userIdB) => {
  const hive = await Hive.exists({ members: { $all: [userIdA, userIdB] } });
  return !!hive;
};
