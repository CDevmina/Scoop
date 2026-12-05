'use strict';

const redisClient = require('./redisClient');
const { clientKeyFor } = require('./clientKey');

// Fixed-window request counter in Redis, keyed by the caller's address.
// Answers 429 with Retry-After once the window is used up.
//
// If Redis can't be reached the request is let through and the error is
// logged: an outage shouldn't lock everyone out of logging in, and the seat
// holds themselves need Redis anyway.
function rateLimit({ name, max, windowSeconds }) {
  return async function rateLimitMiddleware(req, res, next) {
    const key = `rl:${name}:${clientKeyFor(req)}`;
    let count;
    try {
      count = await redisClient.incr(key);
      if (count === 1) {
        await redisClient.expire(key, windowSeconds);
      }
    } catch (err) {
      console.error(`Rate limit "${name}" skipped, Redis error:`, err.message);
      return next();
    }

    if (count > max) {
      let retryAfter = windowSeconds;
      try {
        const ttl = await redisClient.ttl(key);
        if (ttl > 0) retryAfter = ttl;
      } catch (err) {
        // Keep the full window as the hint
      }
      res.set('Retry-After', String(retryAfter));
      res.status(429).json({ message: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    next();
  };
}

// Limits per address. Numbers are generous for a person clicking through the
// site and small for a script.
const limits = {
  login: rateLimit({ name: 'login', max: 10, windowSeconds: 15 * 60 }),
  register: rateLimit({ name: 'register', max: 5, windowSeconds: 60 * 60 }),
  holdCreate: rateLimit({ name: 'hold-create', max: 12, windowSeconds: 10 * 60 }),
  holdChange: rateLimit({ name: 'hold-change', max: 90, windowSeconds: 60 }),
  bookingCreate: rateLimit({ name: 'booking-create', max: 6, windowSeconds: 10 * 60 }),
  bookingDaily: rateLimit({ name: 'booking-day', max: 20, windowSeconds: 24 * 60 * 60 }),
  payment: rateLimit({ name: 'payment', max: 10, windowSeconds: 10 * 60 }),
};

module.exports = { rateLimit, limits };
