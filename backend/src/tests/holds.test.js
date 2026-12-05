'use strict';

// Seat holds: how long they last, how many one visitor can have, and how
// much of a showing can be held at once.

jest.mock('../utils/redisClient', () => require('./fakeRedis').createFakeRedis());
jest.mock('../utils/socketUtil');
jest.mock('../utils/mongoUtil');

const redis = require('../utils/redisClient');
const { getSocketIO } = require('../utils/socketUtil');
const { getDB } = require('../utils/mongoUtil');
const Holds = require('../utils/redisService');
const Sessions = require('../service/SessionsService');
const limits = require('../config/limits');

const USER = '60f1b7e7c50b02b4c8cfc048';
const OTHER_USER = '60f1b7e7c50b02b4c8cfc04a';
const visitor = (clientKey, overrides = {}) => ({ userId: USER, isDemo: true, clientKey, ...overrides });

let now;
let room;
let dbMock;
let showtime = 0;

beforeEach(() => {
  now = 1_800_000_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  room = { emit: jest.fn() };
  getSocketIO.mockReturnValue({ to: jest.fn().mockReturnValue(room) });
  dbMock = {
    collection: jest.fn().mockReturnThis(),
    find: jest.fn().mockReturnThis(),
    findOne: jest.fn().mockResolvedValue({ _id: 'movie' }),
    toArray: jest.fn().mockResolvedValue([]),
  };
  getDB.mockReturnValue(dbMock);
  // A fresh showing per test, so state in the shared fake never leaks
  showtime += 1;
});

afterEach(() => {
  jest.restoreAllMocks();
});

const st = () => `st-${showtime}`;
const hold = (seats, holder) =>
  Sessions.createBookingSession(
    { showtimeId: st(), selectedSeats: seats, adultTickets: seats.length, childTickets: 0 },
    holder
  );
const change = (sessionId, seats, holder) =>
  Sessions.updateBookingSession(
    sessionId,
    { showtimeId: st(), selectedSeats: seats, adultTickets: seats.length, childTickets: 0 },
    holder
  );

describe('a seat hold', () => {
  it('locks its seats until a fixed time and tells the showing', async () => {
    const h = await hold(['A1', 'A2'], visitor(`c${showtime}`));

    expect(h.expiresAt).toBe(now + limits.HOLD_SECONDS * 1000);
    expect(h.expiresIn).toBe(limits.HOLD_SECONDS);
    expect(await redis.get(`lock_${st()}_A1`)).toBe(h.sessionId);
    expect(room.emit).toHaveBeenCalledWith('seats-locked', {
      seats: ['A1', 'A2'], holdTag: h.holdTag, expiresAt: h.expiresAt,
    });
    // The private session id never goes out to the room
    expect(JSON.stringify(room.emit.mock.calls)).not.toContain(h.sessionId);
  });

  it('keeps its original expiry when the seats change', async () => {
    const who = visitor(`c${showtime}`);
    const h = await hold(['A1'], who);
    now += 60_000;

    const changed = await change(h.sessionId, ['A1', 'A2'], who);

    expect(changed.expiresAt).toBe(h.expiresAt);
    expect(changed.expiresIn).toBe(limits.HOLD_SECONDS - 60);
  });

  it('is gone once its time is up, and its seats are free', async () => {
    const who = visitor(`c${showtime}`);
    const h = await hold(['A1'], who);
    now += limits.HOLD_SECONDS * 1000;

    await expect(Sessions.getBookingSession(h.sessionId, who)).rejects.toThrow('Session not found');
    expect(await redis.get(`lock_${st()}_A1`)).toBeNull();
    await expect(hold(['A1'], visitor(`other${showtime}`))).resolves.toBeDefined();
  });

  it('cannot take a seat someone else is holding, and keeps none of the others', async () => {
    await hold(['A3'], visitor(`a${showtime}`));

    await expect(hold(['A2', 'A3'], visitor(`b${showtime}`))).rejects.toThrow('Seat A3 is being held by someone else');
    expect(await redis.get(`lock_${st()}_A2`)).toBeNull();
  });

  it('frees its seats at once when released', async () => {
    const who = visitor(`c${showtime}`);
    const h = await hold(['A1', 'A2'], who);

    await Sessions.deleteBookingSession(h.sessionId, who);

    expect(await redis.get(`lock_${st()}_A1`)).toBeNull();
    expect(room.emit).toHaveBeenLastCalledWith('seats-unlocked', { seats: ['A1', 'A2'], holdTag: h.holdTag });
    expect(await Holds.heldSeats(st())).toEqual([]);
  });

  it('can only be read or changed by the account that made it', async () => {
    const h = await hold(['A1'], visitor(`c${showtime}`));
    const stranger = visitor(`x${showtime}`, { userId: OTHER_USER, isDemo: false });

    await expect(Sessions.getBookingSession(h.sessionId, stranger)).rejects.toThrow('Unauthorized');
    await expect(change(h.sessionId, ['A1', 'A2'], stranger)).rejects.toThrow('Unauthorized');
    await expect(Sessions.deleteBookingSession(h.sessionId, stranger)).rejects.toThrow('Unauthorized');
  });

  it('stays on one showing', async () => {
    const who = visitor(`c${showtime}`);
    const h = await hold(['A1'], who);
    await expect(Sessions.updateBookingSession(
      h.sessionId, { showtimeId: 'elsewhere', selectedSeats: ['A1'], adultTickets: 1, childTickets: 0 }, who
    )).rejects.toThrow('A hold covers one showing');
  });
});

describe('hold limits', () => {
  it(`allows ${limits.MAX_HOLDS_PER_CLIENT} open holds per address`, async () => {
    const who = visitor(`c${showtime}`);
    for (let i = 0; i < limits.MAX_HOLDS_PER_CLIENT; i += 1) {
      await hold([], who);
    }
    const err = await hold([], who).catch((e) => e);
    expect(err.message).toMatch(/already have \d+ seat holds open/);
    expect(err.status).toBe(429);
  });

  it('frees a slot when a hold runs out', async () => {
    const who = visitor(`c${showtime}`);
    for (let i = 0; i < limits.MAX_HOLDS_PER_CLIENT; i += 1) {
      await hold([], who);
    }
    now += limits.HOLD_SECONDS * 1000 + 1;
    await expect(hold([], who)).resolves.toBeDefined();
  });

  it('counts holds per account too, except for the shared demo account', async () => {
    const userId = `60f1b7e7c50b02b4c8cf${String(showtime).padStart(4, '0')}`;
    for (let i = 0; i < limits.MAX_HOLDS_PER_USER; i += 1) {
      await hold([], { userId, isDemo: false, clientKey: `ip${i}-${showtime}` });
    }
    await expect(hold([], { userId, isDemo: false, clientKey: `fresh-${showtime}` }))
      .rejects.toThrow('Your account already has');

    // Different visitors on the demo account don't block each other
    for (let i = 0; i < limits.MAX_HOLDS_PER_USER + 1; i += 1) {
      await expect(hold([], visitor(`demo${i}-${showtime}`))).resolves.toBeDefined();
    }
  });

  it('caps how much of one showing can be on hold at once', async () => {
    const cap = Math.floor(200 * limits.MAX_HELD_SHARE_PER_SHOWTIME);
    const rows = 'ABCDEFGHIJ';
    const seats = [];
    for (const r of rows) for (const n of [1, 2, 3, 4, 5, 7, 8, 9, 10, 11]) seats.push(`${r}${n}`);

    let i = 0;
    for (; i + 6 <= cap; i += 6) {
      await hold(seats.slice(i, i + 6), visitor(`v${i}-${showtime}`));
    }
    const left = cap - i;
    const err = await hold(seats.slice(i, i + left + 1), visitor(`late-${showtime}`)).catch((e) => e);
    expect(err.message).toContain('Too many seats for this showing are on hold');
    expect(err.status).toBe(429);
  });

  it('stops one address holding the same seat over and over', async () => {
    const who = visitor(`c${showtime}`);
    for (let i = 0; i < limits.MAX_REHOLDS_PER_SEAT; i += 1) {
      const h = await hold(['B4'], who);
      await Sessions.deleteBookingSession(h.sessionId, who);
    }
    await expect(hold(['B4'], who)).rejects.toThrow("You've already held seat B4");

    // Someone else can still take it
    await expect(hold(['B4'], visitor(`other-${showtime}`))).resolves.toBeDefined();

    // And it clears after the window
    now += limits.REHOLD_WINDOW_SECONDS * 1000 + 1;
    await expect(hold(['B4'], who)).resolves.toBeDefined();
  });

  it("doesn't count picking the same seat again within one hold", async () => {
    const who = visitor(`c${showtime}`);
    const h = await hold([], who);
    for (let i = 0; i < limits.MAX_REHOLDS_PER_SEAT + 2; i += 1) {
      await change(h.sessionId, ['C1'], who);
      await change(h.sessionId, [], who);
    }
    await expect(change(h.sessionId, ['C1'], who)).resolves.toBeDefined();
  });
});

describe('seat selection checks', () => {
  const who = () => visitor(`c${showtime}`);

  it.each([
    [['A1', 'A2', 'A3', 'A4', 'A5', 'A7', 'A8'], 'Maximum 6 seats'],
    [['A6'], 'There is no seat "A6"'],
    [['Z1'], 'There is no seat "Z1"'],
    [['A1', 'A1'], 'The same seat is listed twice'],
  ])('rejects %j', async (seats, message) => {
    await expect(hold(seats, who())).rejects.toThrow(message);
  });

  it('rejects ticket counts that are not whole numbers', async () => {
    await expect(Sessions.createBookingSession(
      { showtimeId: st(), selectedSeats: ['A1'], adultTickets: 1.5, childTickets: -0.5 }, who()
    )).rejects.toThrow('Ticket counts must be whole numbers');
  });

  it('rejects seats that are already booked', async () => {
    dbMock.toArray.mockResolvedValueOnce([{ seats: [{ seatNumber: 'A1' }] }]);
    await expect(hold(['A1'], who())).rejects.toThrow('already booked');
  });
});
