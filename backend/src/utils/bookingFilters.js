'use strict';

// Bookings that take a seat: paid ones, and unpaid ones whose hold hasn't run
// out yet. A pending booking left behind by someone who never paid stops
// blocking its seats once expiresAt passes.
function activeBookingQuery(extra = {}, now = new Date()) {
  return {
    ...extra,
    $or: [
      { status: 'CONFIRMED' },
      { status: 'PENDING', expiresAt: { $gt: now } },
    ],
  };
}

module.exports = { activeBookingQuery };
