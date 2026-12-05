'use strict';

// Thrown when a request is fine but would go over one of the booking limits.
// Controllers answer these with 429 instead of 400.
class LimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LimitError';
    this.status = 429;
  }
}

const statusFor = (err, fallback) => (err && err.status) || fallback;

module.exports = { LimitError, statusFor };
