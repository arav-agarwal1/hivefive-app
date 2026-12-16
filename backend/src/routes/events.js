import express from 'express';
import mongoose from 'mongoose';
import { authenticateToken } from '../middleware/auth.js';
import {
  getCurrentUser,
  isHiveAdmin,
  isValidId,
  loadHiveForMember,
  requireHiveMember,
  sendError
} from '../middleware/hiveAccess.js';
import Event from '../models/Event.js';
import Hive from '../models/Hive.js';
import InteractionLog from '../models/InteractionLog.js';
import { generateEventProposals } from '../services/hiveAgent.js';

const router = express.Router();

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 5000;
const MAX_PROPOSED_TIMES = 20;

const populateEvent = (query) => query
  .populate('createdBy', 'name profilePhoto')
  .populate('acceptedBy', 'name profilePhoto')
  .populate('declinedBy', 'name profilePhoto')
  .populate({
    path: 'swipeLogs.reactionMediaId',
    select: 'fileURL fileType facialSentiment caption uploaderID',
    populate: {
      path: 'uploaderID',
      select: 'name profilePhoto'
    }
  })
  .populate('swipeLogs.userID', 'name profilePhoto');

// Returns a clean GeoJSON location, null to clear it, or undefined if invalid.
const cleanLocation = (location) => {
  if (location === null) return null;
  if (!location || typeof location !== 'object') return undefined;
  const coords = location.coordinates;
  if (!Array.isArray(coords) || coords.length !== 2 ||
      !coords.every((c) => typeof c === 'number' && Number.isFinite(c))) {
    return undefined;
  }
  const str = (v) => (typeof v === 'string' ? v.slice(0, 500) : '');
  return {
    type: 'Point',
    coordinates: [coords[0], coords[1]], // [longitude, latitude]
    address: str(location.address),
    name: str(location.name)
  };
};

const toDate = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

// Loads the event and checks that the current user belongs to its hive.
// Sends the response and returns null on failure. Non-members get 404.
const loadEventForMember = async (req, res) => {
  if (!isValidId(req.params.id)) {
    sendError(res, 404, 'Event not found');
    return null;
  }
  const user = await getCurrentUser(req);
  if (!user) {
    sendError(res, 404, 'User not found');
    return null;
  }
  const event = await Event.findById(req.params.id);
  if (!event) {
    sendError(res, 404, 'Event not found');
    return null;
  }
  const hive = await Hive.findById(event.hiveID);
  if (!hive || !hive.members.some((id) => id.toString() === user._id.toString())) {
    sendError(res, 404, 'Event not found');
    return null;
  }
  return { user, hive, event };
};

// Get events for a hive
router.get('/hive/:hiveId', authenticateToken, requireHiveMember('hiveId'), async (req, res) => {
  try {
    const events = await populateEvent(Event.find({ hiveID: req.hiveContext.hive._id }))
      .sort({ createdAt: -1 });
    res.json(events);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch events', error);
  }
});

// Get event by ID (hive members only)
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const ctx = await loadEventForMember(req, res);
    if (!ctx) return;
    const event = await populateEvent(Event.findById(ctx.event._id));
    res.json(event);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch event', error);
  }
});

// Create event (triggers Hive Agent)
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { hiveID, title, description, location } = req.body;

    if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE) {
      return res.status(400).json({ error: 'Title is required' });
    }
    if (description !== undefined && description !== null &&
        (typeof description !== 'string' || description.length > MAX_DESCRIPTION)) {
      return res.status(400).json({ error: 'Invalid description' });
    }

    const ctx = await loadHiveForMember(req, res, hiveID);
    if (!ctx) return;
    const { user } = ctx;

    const hive = await Hive.findById(ctx.hive._id).populate('members');

    // Generate event proposals using Hive Agent
    const proposedTimes = await generateEventProposals(hive, user);

    const event = new Event({
      hiveID: hive._id,
      title: title.trim(),
      description: description || '',
      proposedTimes,
      location: location ? (cleanLocation(location) ?? null) : null,
      createdBy: user._id,
      status: 'proposed'
    });

    await event.save();

    // Trigger Buzz follow-up message (async, don't wait for it)
    setImmediate(async () => {
      try {
        const { generateEventFollowUp } = await import('../services/buzzService.js');
        const Chat = (await import('../models/Chat.js')).default;
        const followUp = await generateEventFollowUp(event._id);
        if (followUp) {
          const buzzMessage = new Chat({
            hiveId: hive._id,
            sender: null,
            message: followUp,
            isBuzzMessage: true,
            eventId: event._id,
            metadata: {
              type: 'event_followup',
              eventTitle: event.title
            }
          });
          await buzzMessage.save();
        }
      } catch (buzzError) {
        // Don't fail event creation if Buzz fails
        console.warn('Failed to generate Buzz follow-up:', buzzError.message);
      }
    });

    res.status(201).json(event);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return sendError(res, 400, 'Invalid event data', error);
    }
    sendError(res, 500, 'Failed to create event', error);
  }
});

// Swipe on event (or change swipe status)
router.post('/:id/swipe', authenticateToken, async (req, res) => {
  try {
    const { swipeDirection, responseTime, emotionData, reactionMediaId, gpsData } = req.body;

    if (swipeDirection !== 'left' && swipeDirection !== 'right') {
      return res.status(400).json({ error: 'swipeDirection must be "left" or "right"' });
    }
    const safeResponseTime = typeof responseTime === 'number' && Number.isFinite(responseTime) && responseTime >= 0
      ? responseTime
      : 0;

    const ctx = await loadEventForMember(req, res);
    if (!ctx) return;
    const { user, hive, event } = ctx;
    const userId = user._id.toString();

    // Clean emotionData - ensure it's a plain object or null
    let cleanEmotionData = null;
    if (emotionData && typeof emotionData === 'object' && !Array.isArray(emotionData)) {
      try {
        const serialized = JSON.stringify(emotionData);
        if (serialized.length <= 10000) cleanEmotionData = JSON.parse(serialized);
      } catch {
        cleanEmotionData = null;
      }
    }

    // Log interaction (even if changing)
    try {
      const interactionLogData = {
        userID: user._id,
        hiveID: event.hiveID,
        eventID: event._id,
        swipeDirection,
        responseTime: safeResponseTime,
        emotionData: cleanEmotionData
      };

      // Only add gpsData if provided and valid
      const gpsCoords = gpsData?.coordinates;
      if (Array.isArray(gpsCoords) && gpsCoords.length === 2 &&
          gpsCoords.every((c) => typeof c === 'number' && Number.isFinite(c))) {
        interactionLogData.gpsData = { type: 'Point', coordinates: [gpsCoords[0], gpsCoords[1]] };
      }

      await new InteractionLog(interactionLogData).save();
    } catch (logError) {
      // Don't fail the request if logging fails
      console.warn('Failed to save interaction log:', logError.message);
    }

    // Replace any previous swipe by this user
    event.swipeLogs = event.swipeLogs.filter((log) => log.userID.toString() !== userId);

    const validReactionMediaId = isValidId(reactionMediaId)
      ? new mongoose.Types.ObjectId(reactionMediaId)
      : null;

    event.swipeLogs.push({
      userID: user._id,
      swipeDirection,
      responseTime: safeResponseTime,
      emotionData: cleanEmotionData,
      reactionMediaId: validReactionMediaId,
      timestamp: new Date()
    });

    // Update accepted/declined arrays
    if (swipeDirection === 'right') {
      if (!event.acceptedBy.some((id) => id.toString() === userId)) event.acceptedBy.push(user._id);
      event.declinedBy = event.declinedBy.filter((id) => id.toString() !== userId);
    } else {
      if (!event.declinedBy.some((id) => id.toString() === userId)) event.declinedBy.push(user._id);
      event.acceptedBy = event.acceptedBy.filter((id) => id.toString() !== userId);
    }

    // Re-check if event should be confirmed/cancelled
    const allMembersResponded = hive.members.every((memberId) =>
      event.acceptedBy.some((id) => id.toString() === memberId.toString()) ||
      event.declinedBy.some((id) => id.toString() === memberId.toString())
    );

    if (allMembersResponded && event.status === 'proposed') {
      const acceptanceRate = event.acceptedBy.length / hive.members.length;
      if (acceptanceRate >= 0.5) { // At least 50% acceptance
        event.status = 'confirmed';
        event.confirmedTime = event.proposedTimes[0];
      } else {
        event.status = 'cancelled';
      }
    } else if (!allMembersResponded && (event.status === 'confirmed' || event.status === 'cancelled')) {
      // If someone changed their vote and not all members have responded, reset to proposed
      event.status = 'proposed';
      event.confirmedTime = null;
    }

    await event.save();

    const populatedEvent = await populateEvent(Event.findById(event._id));
    res.json(populatedEvent);
  } catch (error) {
    const statusCode = error.name === 'ValidationError' || error.name === 'CastError' ? 400 : 500;
    sendError(res, statusCode, 'Failed to update swipe status', error);
  }
});

// Delete event (creator or hive admin)
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const ctx = await loadEventForMember(req, res);
    if (!ctx) return;
    const { user, hive, event } = ctx;

    if (event.createdBy.toString() !== user._id.toString() && !isHiveAdmin(hive, user._id)) {
      return res.status(403).json({ error: 'Only the event creator can delete this event' });
    }

    // Media for the event is kept; only the event document is removed.
    await Event.findByIdAndDelete(event._id);
    res.json({ message: 'Event deleted successfully' });
  } catch (error) {
    sendError(res, 500, 'Failed to delete event', error);
  }
});

// Update event (creator or hive admin). Only whitelisted fields can change;
// votes, status, swipe logs, sentiment scores and ownership are server-managed.
router.put('/:id', authenticateToken, async (req, res) => {
  try {
    const ctx = await loadEventForMember(req, res);
    if (!ctx) return;
    const { user, hive, event } = ctx;

    if (event.createdBy.toString() !== user._id.toString() && !isHiveAdmin(hive, user._id)) {
      return res.status(403).json({ error: 'Only the event creator can edit this event' });
    }

    const { title, description, location, proposedTimes, confirmedTime } = req.body;

    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE) {
        return res.status(400).json({ error: 'Invalid title' });
      }
      event.title = title.trim();
    }

    if (description !== undefined) {
      if (description !== null && (typeof description !== 'string' || description.length > MAX_DESCRIPTION)) {
        return res.status(400).json({ error: 'Invalid description' });
      }
      event.description = description || '';
    }

    if (location !== undefined) {
      const cleaned = cleanLocation(location);
      if (cleaned === undefined) {
        return res.status(400).json({ error: 'Invalid location' });
      }
      event.location = cleaned;
    }

    if (proposedTimes !== undefined) {
      if (!Array.isArray(proposedTimes) || proposedTimes.length === 0 || proposedTimes.length > MAX_PROPOSED_TIMES) {
        return res.status(400).json({ error: 'proposedTimes must be a non-empty list of dates' });
      }
      const dates = proposedTimes.map(toDate);
      if (dates.some((d) => d === null)) {
        return res.status(400).json({ error: 'proposedTimes must be a non-empty list of dates' });
      }
      event.proposedTimes = dates;
    }

    if (confirmedTime !== undefined) {
      if (confirmedTime === null) {
        event.confirmedTime = null;
      } else {
        const d = toDate(confirmedTime);
        if (!d) {
          return res.status(400).json({ error: 'Invalid confirmedTime' });
        }
        event.confirmedTime = d;
      }
    }

    await event.save();
    res.json(event);
  } catch (error) {
    sendError(res, 400, 'Failed to update event', error);
  }
});

export default router;
