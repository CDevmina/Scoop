'use strict';

// Every limit that stops one visitor from tying up a showing lives here, so
// they can be read in one place and tuned per deployment with env vars.

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number, got "${raw}"`);
  }
  return value;
}

module.exports = {
  // How long a seat hold lasts, from picking seats to paying. Changing seats
  // doesn't restart the clock.
  HOLD_SECONDS: intFromEnv('SEAT_HOLD_SECONDS', 300),

  // Seats one hold (and so one booking) can cover.
  MAX_SEATS_PER_HOLD: 6,

  // Open holds at once, counted per network address and per account. The
  // shared demo account only gets the address limit, since every visitor
  // uses it.
  MAX_HOLDS_PER_CLIENT: intFromEnv('MAX_HOLDS_PER_CLIENT', 2),
  MAX_HOLDS_PER_USER: intFromEnv('MAX_HOLDS_PER_USER', 2),

  // Share of a showing's seats that can be on hold at the same time, across
  // everyone. Holds past this wait until others finish or run out.
  MAX_HELD_SHARE_PER_SHOWTIME: 0.3,

  // The same address can put a hold on the same seat this many times per
  // window. Stops someone chaining holds to keep a seat forever.
  MAX_REHOLDS_PER_SEAT: 2,
  REHOLD_WINDOW_SECONDS: 30 * 60,

  // Booked seats (pending or confirmed) per showing.
  MAX_BOOKED_SEATS_PER_CLIENT_PER_SHOWTIME: 12,
  MAX_BOOKED_SEATS_PER_USER_PER_SHOWTIME: 12,
  // The demo account as a whole never takes more than this share of a
  // showing. Demo bookings are cleared every night by the seed job.
  MAX_DEMO_SHARE_PER_SHOWTIME: 0.5,
};
