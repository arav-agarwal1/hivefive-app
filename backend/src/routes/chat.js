import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken } from '../middleware/auth.js';
import { isValidId, requireHiveMember, sendError } from '../middleware/hiveAccess.js';
import Chat from '../models/Chat.js';
import Event from '../models/Event.js';
import { generateBuzzResponse, shouldTriggerBuzz, generateEventFollowUp } from '../services/buzzService.js';

const router = express.Router();

const MAX_MESSAGE_LENGTH = 2000;

// Stricter limit for endpoints that can call the Gemini/Vertex AI model.
// Keyed by Firebase uid (runs after authenticateToken).
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.CHAT_RATE_LIMIT_PER_MINUTE) || 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.uid || 'anonymous',
  message: { error: 'Too many chat messages. Please wait a minute and try again.' }
});

// Get chat messages for a hive
router.get('/:hiveId', authenticateToken, requireHiveMember('hiveId'), async (req, res) => {
  try {
    // Get chat messages (most recent first, limit to last 100)
    const requested = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requested) && requested > 0 ? Math.min(requested, 100) : 100;
    const messages = await Chat.find({ hiveId: req.hiveContext.hive._id })
      .populate({
        path: 'sender',
        select: 'name profilePhoto',
        options: { strictPopulate: false } // Allow null sender for Buzz messages
      })
      .populate('mentions', 'name')
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean(); // Use lean() for better performance

    // Deduplicate messages by _id (convert to string for consistent comparison)
    const seen = new Set();
    const uniqueMessages = messages.filter(msg => {
      if (!msg._id) return false;
      const id = msg._id.toString();
      if (seen.has(id)) {
        return false;
      }
      seen.add(id);
      return true;
    });
    
    // Additional deduplication by content + timestamp + sender (fallback)
    const contentSeen = new Set();
    const finalMessages = uniqueMessages.filter(msg => {
      const senderId = msg.sender?._id?.toString() || (msg.isBuzzMessage ? 'buzz' : 'unknown');
      const contentKey = `${msg.message}-${msg.timestamp}-${senderId}`;
      if (contentSeen.has(contentKey)) {
        return false;
      }
      contentSeen.add(contentKey);
      return true;
    });

    // Convert to JSON and handle reactions Map
    const messagesWithReactions = finalMessages.map(msg => {
      // Convert reactions Map to object for JSON response
      if (msg.reactions) {
        if (msg.reactions instanceof Map) {
          msg.reactions = Object.fromEntries(msg.reactions);
        } else if (typeof msg.reactions === 'object') {
          // Ensure arrays are properly formatted
          const reactionsObj = {};
          Object.entries(msg.reactions).forEach(([emoji, userIds]) => {
            reactionsObj[emoji] = Array.isArray(userIds) ? userIds : [userIds];
          });
          msg.reactions = reactionsObj;
        }
      } else {
        msg.reactions = {};
      }
      
      return msg;
    });

    // Reverse to get chronological order
    res.json(messagesWithReactions.reverse());
  } catch (error) {
    sendError(res, 500, 'Failed to fetch chat messages', error);
  }
});

// Send a chat message
router.post('/:hiveId', authenticateToken, aiLimiter, requireHiveMember('hiveId'), async (req, res) => {
  try {
    const { user } = req.hiveContext;
    const { message, eventId, mentions = [] } = req.body;

    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message cannot be empty' });
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters)` });
    }
    if (eventId !== undefined && eventId !== null && !isValidId(eventId)) {
      return res.status(400).json({ error: 'Invalid eventId' });
    }
    if (!Array.isArray(mentions) || mentions.length > 50 || !mentions.every(isValidId)) {
      return res.status(400).json({ error: 'Invalid mentions' });
    }

    // Create user message
    const chatMessage = new Chat({
      hiveId: req.params.hiveId,
      sender: user._id,
      message: message.trim(),
      isBuzzMessage: false,
      mentions,
      eventId: eventId || null
    });

    await chatMessage.save();
    await chatMessage.populate('sender', 'name profilePhoto');
    await chatMessage.populate('mentions', 'name');

    // Check if we should trigger Buzz
    let buzzMessage = null;
    if (await shouldTriggerBuzz(message, eventId)) {
      // Get recent conversation history (include the message we just saved)
      // Use lean() and deduplicate to avoid duplicates
      const allMessages = await Chat.find({ hiveId: req.params.hiveId })
        .populate('sender', 'name')
        .sort({ timestamp: -1 })
        .limit(15)
        .lean();
      
      // Deduplicate by _id
      const seen = new Set();
      const recentMessages = allMessages
        .filter(msg => {
          const id = msg._id?.toString();
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        })
        .reverse()
        .slice(-10); // Last 10 unique messages

      // Generate Buzz response
      const buzzResponse = await generateBuzzResponse(
        req.params.hiveId,
        recentMessages,
        message,
        user._id
      );

      // Create and save Buzz message (only if we got a response)
      if (buzzResponse && buzzResponse.trim()) {
        buzzMessage = new Chat({
          hiveId: req.params.hiveId,
          sender: null, // Buzz doesn't have a user ID
          message: buzzResponse.trim(),
          isBuzzMessage: true,
          mentions: [],
          eventId: eventId || null,
          metadata: {
            triggeredBy: user._id,
            triggerMessage: message
          }
        });

        await buzzMessage.save();
      }
    }

    // Return user message and optionally Buzz response
    res.json({
      userMessage: chatMessage,
      buzzMessage: buzzMessage
    });
  } catch (error) {
    sendError(res, 500, 'Failed to send message', error);
  }
});

// Add reaction to a message
router.post('/:hiveId/messages/:messageId/reactions', authenticateToken, requireHiveMember('hiveId'), async (req, res) => {
  try {
    const { user, hive } = req.hiveContext;

    const { emoji } = req.body;
    if (typeof emoji !== 'string' || !emoji || emoji.length > 16) {
      return res.status(400).json({ error: 'Emoji is required' });
    }
    if (!isValidId(req.params.messageId)) {
      return res.status(404).json({ error: 'Message not found' });
    }

    // The message must belong to the hive the caller is a member of
    const message = await Chat.findOne({ _id: req.params.messageId, hiveId: hive._id });
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }

    // Initialize reactions map if needed
    if (!message.reactions) {
      message.reactions = new Map();
    }

    // Convert Map to object for easier manipulation
    const reactionsObj = {};
    if (message.reactions instanceof Map) {
      message.reactions.forEach((value, key) => {
        reactionsObj[key] = Array.isArray(value) ? value : [value];
      });
    } else if (typeof message.reactions === 'object') {
      Object.assign(reactionsObj, message.reactions);
    }

    // Get current reactions for this emoji
    const currentReactions = reactionsObj[emoji] || [];
    
    // Toggle reaction (add if not present, remove if present)
    const userIndex = currentReactions.findIndex(id => 
      (typeof id === 'object' ? id._id?.toString() : id?.toString()) === user._id.toString()
    );
    
    if (userIndex >= 0) {
      currentReactions.splice(userIndex, 1);
    } else {
      currentReactions.push(user._id);
    }

    // Update reactions
    if (currentReactions.length === 0) {
      delete reactionsObj[emoji];
    } else {
      reactionsObj[emoji] = currentReactions;
    }

    // Convert back to Map
    message.reactions = new Map(Object.entries(reactionsObj));

    await message.save();
    await message.populate('sender', 'name profilePhoto');

    // Convert reactions Map to object for JSON response
    const messageObj = message.toObject();
    if (messageObj.reactions instanceof Map) {
      messageObj.reactions = Object.fromEntries(messageObj.reactions);
    }

    res.json(messageObj);
  } catch (error) {
    sendError(res, 500, 'Failed to add reaction', error);
  }
});

// Clear all chat messages for a hive (hive creator only)
router.delete('/:hiveId', authenticateToken, requireHiveMember('hiveId', { requireAdmin: true }), async (req, res) => {
  try {
    // Delete all chat messages for this hive
    const result = await Chat.deleteMany({ hiveId: req.hiveContext.hive._id });
    
    res.json({ 
      message: 'Chat cleared successfully',
      deletedCount: result.deletedCount
    });
  } catch (error) {
    sendError(res, 500, 'Failed to clear chat', error);
  }
});

// Trigger Buzz for event follow-up (called when event is created)
router.post('/:hiveId/event-followup/:eventId', authenticateToken, aiLimiter, requireHiveMember('hiveId'), async (req, res) => {
  try {
    const { hive } = req.hiveContext;
    if (!isValidId(req.params.eventId)) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // The event must belong to this hive
    const event = await Event.findOne({ _id: req.params.eventId, hiveID: hive._id });
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Generate follow-up question from Buzz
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
      res.json(buzzMessage);
    } else {
      res.json({ message: 'No follow-up generated' });
    }
  } catch (error) {
    sendError(res, 500, 'Failed to generate follow-up', error);
  }
});

export default router;

