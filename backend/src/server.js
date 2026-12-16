import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { sanitizeInput } from './middleware/sanitize.js';
import { connectDB } from './config/database.js';
import userRoutes from './routes/users.js';
import hiveRoutes from './routes/hives.js';
import eventRoutes from './routes/events.js';
import mediaRoutes from './routes/media.js';
import authRoutes from './routes/auth.js';
import calendarRoutes from './routes/calendar.js';
import userCalendarRoutes from './routes/userCalendar.js';
import chatRoutes from './routes/chat.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5001;
const isDevelopment = process.env.NODE_ENV === 'development';

// Behind a reverse proxy (Railway, Render, Heroku...) set TRUST_PROXY=1 so rate
// limiting sees real client IPs. Leave unset when the app is exposed directly,
// otherwise clients could spoof X-Forwarded-For to dodge the limiter.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isNaN(hops) ? process.env.TRUST_PROXY : hops);
}
app.disable('x-powered-by');

// Security headers. This is a JSON API consumed from another origin, so allow
// cross-origin reads of its responses (CORS still decides who may call it).
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

// Middleware
// Deployed frontend origins come from FRONTEND_URL (comma-separated).
const allowedOrigins = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map((o) => o.trim()).filter(Boolean) : [])
];

// Remove duplicates
const uniqueOrigins = [...new Set(allowedOrigins)];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    
    // Check if origin is in allowed list
    if (uniqueOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else if (isDevelopment) {
      // In development, allow all origins. Never run with NODE_ENV=development in production.
      callback(null, true);
    } else {
      console.warn('CORS blocked origin:', origin);
      callback(null, false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
// Strip "$"-prefixed and dotted keys from body/query (NoSQL operator injection).
app.use(sanitizeInput);

// Health check (before routes)
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'HiveFive API is running' });
});

// Database connection
connectDB();

// General API rate limit (per IP). The AI-backed chat endpoints have a stricter
// per-user limit in routes/chat.js.
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.API_RATE_LIMIT_PER_15_MIN) || 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' }
}));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/hives', hiveRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/calendar', calendarRoutes);
app.use('/api/user-calendar', userCalendarRoutes);
app.use('/api/chat', chatRoutes);

// Error handling middleware
app.use((err, req, res, next) => {
  // Body-parser errors (malformed JSON, payload too large) carry a 4xx status.
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err.stack);
  res.status(status).json({
    error: status === 413 ? 'Request body too large' : status < 500 ? 'Bad request' : 'Something went wrong!',
    message: isDevelopment ? err.message : undefined
  });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Please stop the other process or use a different port.`);
    process.exit(1);
  }
  throw err;
});

