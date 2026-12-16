import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import { sendError } from '../middleware/hiveAccess.js';
import User from '../models/User.js';

const router = express.Router();

// Get current user
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await User.findOne({ email: req.user.email }).select('-googleCalendarRefreshToken');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    res.json(user);
  } catch (error) {
    sendError(res, 500, 'Failed to fetch user', error);
  }
});

export default router;
