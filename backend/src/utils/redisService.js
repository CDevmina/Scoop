'use strict';

const crypto = require('crypto');
const redisClient = require('./redisClient');
const { getSocketIO } = require('./socketUtil');
const { LimitError } = require('./errors');
const limits = require('../config/limits');
const { CAPACITY } = require('./seatLayout');

// Seat holds in Redis.
//
//   <sessionId>                          the hold itself, JSON, expires with it
//   lock_<showtimeId>_<seat>             sessionId holding that seat
//   held:<showtimeId>                    sorted set of held seats, score = expiry
//   holds:client:<clientKey>             open holds per address, score = expiry
//   holds:user:<userId>                  open holds per account, score = expiry
//   rehold:<showtimeId>:<seat>:<client>  times this address held this seat lately
//
// A hold has a fixed expiresAt set when it is created. Changing seats never
// moves it, so nobody can keep seats by fiddling with the selection.

const lockKey = (showtimeId, seat) => `lock_${showtimeId}_${seat}`;
const heldKey = (showtimeId) => `held:${showtimeId}`;
const clientHoldsKey = (clientKey) => `holds:client:${clientKey}`;
const userHoldsKey = (userId) => `holds:user:${userId}`;
const reholdKey = (showtimeId, seat, clientKey) => `rehold:${showtimeId}:${seat}:${clientKey}`;

const heldSeatCap = () => Math.floor(CAPACITY * limits.MAX_HELD_SHARE_PER_SHOWTIME);

function msLeft(expiresAt, now = Date.now()) {
  return expiresAt - now;
}

function emit(showtimeId, event, payload) {
  getSocketIO().to(`showtime-${showtimeId}`).emit(event, payload);
}

async function openHoldCount(key, now) {
  await redisClient.zRemRangeByScore(key, '-inf', now);
  return redisClient.zCard(key);
}

async function assertHoldSlotsFree(holder, now) {
  const fromClient = await openHoldCount(clientHoldsKey(holder.clientKey), now);
  if (fromClient >= limits.MAX_HOLDS_PER_CLIENT) {
    throw new LimitError(
      `You already have ${fromClient} seat holds open. Finish or cancel one before starting another.`
    );
  }
  if (!holder.isDemo) {
    const fromUser = await openHoldCount(userHoldsKey(holder.userId), now);
    if (fromUser >= limits.MAX_HOLDS_PER_USER) {
      throw new LimitError(
        `Your account already has ${fromUser} seat holds open. Finish or cancel one before starting another.`
      );
    }
  }
}

async function unlockSeats(showtimeId, seats, sessionId) {
  for (const seat of seats) {
    const owner = await redisClient.get(lockKey(showtimeId, seat));
    if (owner === sessionId) {
      await redisClient.del(lockKey(showtimeId, seat));
    }
    if (owner === sessionId || owner === null) {
      await redisClient.zRem(heldKey(showtimeId), seat);
    }
  }
}

// Locks the seats for this hold and returns the seats now counted against the
// re-hold limit. Seats this hold already counted (picked, dropped, picked
// again) aren't counted twice.
async function lockSeats(showtimeId, seats, sessionId, expiresAt, clientKey, counted = []) {
  if (seats.length === 0) return counted;
  const alreadyCounted = new Set(counted);
  const toCount = seats.filter((seat) => !alreadyCounted.has(seat));
  const now = Date.now();

  const heldNow = await openHoldCount(heldKey(showtimeId), now);
  if (heldNow + seats.length > heldSeatCap()) {
    throw new LimitError(
      'Too many seats for this showing are on hold right now. Try again in a few minutes.'
    );
  }

  for (const seat of toCount) {
    const times = Number(await redisClient.get(reholdKey(showtimeId, seat, clientKey))) || 0;
    if (times >= limits.MAX_REHOLDS_PER_SEAT) {
      throw new LimitError(
        `You've already held seat ${seat} ${times} times in the last half hour. Pick another seat or try later.`
      );
    }
  }

  const ttl = msLeft(expiresAt, now);
  const taken = [];
  for (const seat of seats) {
    const ok = await redisClient.set(lockKey(showtimeId, seat), sessionId, { NX: true, PX: ttl });
    if (ok !== 'OK') {
      await unlockSeats(showtimeId, taken, sessionId);
      throw new Error(`Seat ${seat} is being held by someone else`);
    }
    taken.push(seat);
  }

  await redisClient.zAdd(heldKey(showtimeId), seats.map((seat) => ({ score: expiresAt, value: seat })));

  for (const seat of toCount) {
    const key = reholdKey(showtimeId, seat, clientKey);
    if ((await redisClient.incr(key)) === 1) {
      await redisClient.expire(key, limits.REHOLD_WINDOW_SECONDS);
    }
  }
  return [...counted, ...toCount];
}

async function saveHold(hold) {
  const ttl = msLeft(hold.expiresAt);
  if (ttl <= 0) {
    throw new Error('Your seat hold has run out');
  }
  await redisClient.set(hold.sessionId, JSON.stringify(hold), { PX: ttl });
}

const BookingSessionService = {
  async createSession(sessionData, holder) {
    const now = Date.now();
    await assertHoldSlotsFree(holder, now);

    const sessionId = `hold_${crypto.randomUUID()}`;
    // Shown to everyone watching the showing so their own page can tell its
    // seats apart. The sessionId itself stays private to its owner.
    const holdTag = crypto.randomBytes(6).toString('hex');
    const expiresAt = now + limits.HOLD_SECONDS * 1000;

    const countedSeats = await lockSeats(
      sessionData.showtimeId, sessionData.selectedSeats, sessionId, expiresAt, holder.clientKey
    );

    const hold = {
      ...sessionData,
      sessionId,
      holdTag,
      expiresAt,
      userId: holder.userId,
      clientKey: holder.clientKey,
      isDemo: holder.isDemo,
      countedSeats,
    };
    await saveHold(hold);

    await redisClient.zAdd(clientHoldsKey(holder.clientKey), { score: expiresAt, value: sessionId });
    if (!holder.isDemo) {
      await redisClient.zAdd(userHoldsKey(holder.userId), { score: expiresAt, value: sessionId });
    }

    if (hold.selectedSeats.length) {
      emit(hold.showtimeId, 'seats-locked', { seats: hold.selectedSeats, holdTag, expiresAt });
    }
    return hold;
  },

  // The hold, or null if there is none or it has run out.
  async getSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return null;
    const raw = await redisClient.get(sessionId);
    if (!raw) return null;
    const hold = JSON.parse(raw);
    // Holds from before expiresAt existed are treated as gone.
    if (!hold.expiresAt || hold.expiresAt <= Date.now()) return null;
    return hold;
  },

  // Swap the seats on a hold. Only the difference is locked or unlocked, and
  // the expiry stays where it was.
  async updateSession(hold, changes) {
    const before = new Set(hold.selectedSeats);
    const after = new Set(changes.selectedSeats);
    const added = changes.selectedSeats.filter((s) => !before.has(s));
    const removed = hold.selectedSeats.filter((s) => !after.has(s));

    const countedSeats = await lockSeats(
      hold.showtimeId, added, hold.sessionId, hold.expiresAt, hold.clientKey, hold.countedSeats || []
    );
    await unlockSeats(hold.showtimeId, removed, hold.sessionId);

    const updated = { ...hold, ...changes, countedSeats };
    await saveHold(updated);

    if (removed.length) {
      emit(hold.showtimeId, 'seats-unlocked', { seats: removed, holdTag: hold.holdTag });
    }
    if (added.length) {
      emit(hold.showtimeId, 'seats-locked', { seats: added, holdTag: hold.holdTag, expiresAt: hold.expiresAt });
    }
    return updated;
  },

  async attachBooking(hold, bookingId) {
    const updated = { ...hold, bookingId };
    await saveHold(updated);
    return updated;
  },

  // End a hold. With announce, everyone watching the showing sees the seats
  // come free; after a payment the seats are booked instead, so it's skipped.
  async deleteSession(hold, { announce = true } = {}) {
    await unlockSeats(hold.showtimeId, hold.selectedSeats, hold.sessionId);
    await redisClient.zRem(clientHoldsKey(hold.clientKey), hold.sessionId);
    await redisClient.zRem(userHoldsKey(hold.userId), hold.sessionId);
    await redisClient.del(hold.sessionId);
    if (announce && hold.selectedSeats.length) {
      emit(hold.showtimeId, 'seats-unlocked', { seats: hold.selectedSeats, holdTag: hold.holdTag });
    }
  },

  // Seats on hold for a showing right now, with when each hold runs out.
  async heldSeats(showtimeId) {
    const now = Date.now();
    await redisClient.zRemRangeByScore(heldKey(showtimeId), '-inf', now);
    const entries = await redisClient.zRangeWithScores(heldKey(showtimeId), 0, -1);
    return entries.map(({ value, score }) => ({ seat: value, expiresAt: score }));
  },
};

module.exports = BookingSessionService;
