import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import {
  getCurrentUser,
  isHiveMember,
  isValidId,
  loadHiveForMember,
  requireHiveMember,
  sendError
} from '../middleware/hiveAccess.js';
import Media from '../models/Media.js';
import Event from '../models/Event.js';
import Hive from '../models/Hive.js';
import { analyzeMediaSentiment } from '../services/vertexAI.js';

const router = express.Router();

const FILE_TYPES = ['image', 'video', 'livephoto'];
const STORAGE_HOST = 'firebasestorage.googleapis.com';

// Media records must point at a Firebase Storage object that the uploader
// wrote under their own uid for this hive:
//   hive-media/{hiveId}/{eventId|general}/{uid}/{file}
//   reactions/{hiveId}/{eventId}/{uid}/{file}
// This stops records pointing at arbitrary URLs or at other users' files.
export const isOwnStorageUrl = (fileURL, hiveId, uid) => {
  if (typeof fileURL !== 'string' || fileURL.length > 2048) return false;
  let url;
  try {
    url = new URL(fileURL);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.hostname !== STORAGE_HOST) return false;
  const match = url.pathname.match(/^\/v0\/b\/[^/]+\/o\/([^/]+)$/);
  if (!match) return false;
  let objectPath;
  try {
    objectPath = decodeURIComponent(match[1]);
  } catch {
    return false;
  }
  const parts = objectPath.split('/');
  return parts.length === 5 &&
    (parts[0] === 'hive-media' || parts[0] === 'reactions') &&
    parts[1] === hiveId.toString() &&
    parts[3] === uid &&
    parts.every((p) => p && p !== '.' && p !== '..');
};

// Get media for an event (hive members only)
router.get('/event/:eventId', authenticateToken, async (req, res) => {
  try {
    if (!isValidId(req.params.eventId)) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const event = await Event.findById(req.params.eventId).select('hiveID');
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const ctx = await loadHiveForMember(req, res, event.hiveID.toString());
    if (!ctx) return;

    const media = await Media.find({ eventID: event._id })
      .populate('uploaderID', 'name profilePhoto')
      .populate('reviews.userID', 'name profilePhoto')
      .sort({ timestamp: -1 });

    res.json(media);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch media', error);
  }
});

// Get media for a hive (hive members only)
router.get('/hive/:hiveId', authenticateToken, requireHiveMember('hiveId'), async (req, res) => {
  try {
    const media = await Media.find({ hiveID: req.hiveContext.hive._id })
      .populate('uploaderID', 'name profilePhoto')
      .populate('reviews.userID', 'name profilePhoto')
      .sort({ timestamp: -1 });

    res.json(media);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch media', error);
  }
});

// Upload media (record metadata for a file already in Firebase Storage)
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { eventID, fileURL, fileType, caption, facialSentiment, isReaction, swipeDirection } = req.body;

    if (!isValidId(eventID)) {
      return res.status(404).json({ error: 'Event not found' });
    }
    if (!FILE_TYPES.includes(fileType)) {
      return res.status(400).json({ error: 'Invalid file type' });
    }
    if (caption !== undefined && caption !== null && (typeof caption !== 'string' || caption.length > 1000)) {
      return res.status(400).json({ error: 'Invalid caption' });
    }
    if (swipeDirection !== undefined && swipeDirection !== null && swipeDirection !== 'left' && swipeDirection !== 'right') {
      return res.status(400).json({ error: 'Invalid swipe direction' });
    }

    const event = await Event.findById(eventID);
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const ctx = await loadHiveForMember(req, res, event.hiveID.toString());
    if (!ctx) return;
    const { user } = ctx;

    if (!isOwnStorageUrl(fileURL, event.hiveID, req.user.uid)) {
      return res.status(400).json({ error: 'fileURL must be a file you uploaded to this hive' });
    }

    let finalSentiment = null;
    if (facialSentiment && typeof facialSentiment === 'object' && !Array.isArray(facialSentiment)) {
      const serialized = JSON.stringify(facialSentiment);
      if (serialized.length <= 10000) finalSentiment = JSON.parse(serialized);
    }

    // For reactions, use the provided facialSentiment from face-api.js
    // For other media, analyze using Vertex AI Vision if no sentiment provided
    if (!finalSentiment && isReaction !== true) {
      try {
        finalSentiment = await analyzeMediaSentiment(fileURL, fileType);
      } catch (error) {
        console.error('Error analyzing media sentiment:', error.message);
      }
    }

    const media = new Media({
      eventID: event._id,
      hiveID: event.hiveID,
      uploaderID: user._id,
      fileURL,
      fileType,
      caption: caption || '',
      facialSentiment: finalSentiment,
      isReaction: isReaction === true,
      swipeDirection: swipeDirection || null
    });

    await media.save();

    // Update event sentiment scores
    if (finalSentiment) {
      const rawScore = finalSentiment.sentiment ?? finalSentiment.overallSentiment ?? 0;
      const sentimentScore = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;
      event.sentimentScores.set(user._id.toString(), sentimentScore);
      await event.save();
    }

    const populatedMedia = await Media.findById(media._id)
      .populate('uploaderID', 'name profilePhoto');

    res.status(201).json(populatedMedia);
  } catch (error) {
    sendError(res, 400, 'Failed to save media', error);
  }
});

// Add review to media (hive members only)
router.post('/:id/reviews', authenticateToken, async (req, res) => {
  try {
    const { text, rating } = req.body;

    if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
      return res.status(400).json({ error: 'Review text is required (max 2000 characters)' });
    }
    if (rating !== undefined && rating !== null &&
        !(typeof rating === 'number' && Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
      return res.status(400).json({ error: 'Rating must be an integer from 1 to 5' });
    }
    if (!isValidId(req.params.id)) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const user = await getCurrentUser(req);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const media = await Media.findById(req.params.id);
    if (!media) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const hive = await Hive.findById(media.hiveID);
    if (!isHiveMember(hive, user._id)) {
      return res.status(404).json({ error: 'Media not found' });
    }

    // Check if user already reviewed
    if (media.reviews.some((r) => r.userID.toString() === user._id.toString())) {
      return res.status(400).json({ error: 'Review already exists' });
    }

    media.reviews.push({
      userID: user._id,
      text: text.trim(),
      rating: rating ?? undefined
    });

    await media.save();
    res.json(media);
  } catch (error) {
    sendError(res, 400, 'Failed to add review', error);
  }
});

export default router;
