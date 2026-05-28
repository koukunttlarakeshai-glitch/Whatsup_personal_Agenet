'use strict';

const { createLogger, format, transports } = require('winston');
const path = require('path');

const { combine, timestamp, errors, printf, colorize } = format;

function maskPhoneNumber(phone) {
  if (!phone || typeof phone !== 'string') return '[REDACTED]';
  const digitsOnly = phone.replace(/\D/g, '');
  if (digitsOnly.length < 4) return '[REDACTED]';
  const last4 = digitsOnly.slice(-4);
  const prefix = phone.startsWith('whatsapp:') ? 'whatsapp:+' : '+';
  return `${prefix}****${last4}`;
}

const logFormat = printf(({ level, message, timestamp, stack }) => {
  return `${timestamp} [${level}]: ${stack || message}`;
});

const logger = createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  format: combine(
    timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    errors({ stack: true })
  ),
  transports: [
    new transports.Console({
      format: combine(colorize(), logFormat),
    }),
    new transports.File({
      filename: path.join('logs', 'error.log'),
      level: 'error',
      format: logFormat,
    }),
    new transports.File({
      filename: path.join('logs', 'combined.log'),
      format: logFormat,
    }),
  ],
  exceptionHandlers: [
    new transports.File({ filename: path.join('logs', 'exceptions.log') }),
  ],
  rejectionHandlers: [
    new transports.File({ filename: path.join('logs', 'rejections.log') }),
  ],
});

module.exports = { logger, maskPhoneNumber };
