'use strict';

// Create logs/ before importing logger, which opens file transports on load
const fs = require('fs');
fs.mkdirSync('logs', { recursive: true });

require('dotenv').config();

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { logger } = require('./utils/logger');
const webhookRouter = require('./routes/webhook');
const oauthRouter = require('./routes/oauth');
const gmailWebhookRouter = require('./routes/gmailWebhook');

const app = express();
const PORT = process.env.PORT || 3000;

// Trust the first proxy so req.protocol reflects X-Forwarded-Proto (HTTPS) from ngrok
// Required for Twilio signature validation to reconstruct the correct URL
app.set('trust proxy', 1);

// Parse URL-encoded bodies (Twilio sends application/x-www-form-urlencoded)
app.use(express.urlencoded({ extended: false }));
// Also parse JSON for any future non-Twilio routes
app.use(express.json());

// Rate limiting: 60 requests/minute per IP — generous for real WhatsApp traffic,
// protects against webhook floods and accidental retry loops
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: 'Too many requests from this IP, please try again later.',
});

// Health check — useful for uptime monitors and deployment health probes
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: process.env.NODE_ENV || 'development',
  });
});

// Primary webhook route
app.use('/whatsapp-webhook', webhookLimiter, webhookRouter);

// Gmail OAuth flow
app.use('/oauth', oauthRouter);

// Gmail Pub/Sub push notifications
app.use('/webhooks', gmailWebhookRouter);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Global error handler — Express requires all 4 params to recognize this as error middleware
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  logger.error('Unhandled Express error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

const server = app.listen(PORT, () => {
  logger.info(`WhatsApp AI Agent running on port ${PORT}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  logger.info(`Health check: http://localhost:${PORT}/health`);
  logger.info(`Webhook endpoint: http://localhost:${PORT}/whatsapp-webhook`);
});

// Graceful shutdown — allows in-flight requests to complete before exiting
function gracefulShutdown(signal) {
  logger.info(`${signal} received — starting graceful shutdown`);
  server.close(() => {
    logger.info('HTTP server closed cleanly');
    process.exit(0);
  });
  // Force-exit if shutdown takes more than 10 seconds
  setTimeout(() => {
    logger.error('Graceful shutdown timed out — forcing exit');
    process.exit(1);
  }, 10_000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

module.exports = app;
