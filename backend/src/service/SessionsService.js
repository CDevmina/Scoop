'use strict';

const crypto = require('crypto');
const BookingSessionService = require('../utils/redisService.js');
const { validateSessionData, validateShowtime, assertSeatsNotBooked } = require('../utils/validators');
const limits = require('../config/limits');

// What the owner of a hold gets back. Everything they need to show the
// countdown and carry on to payment.
const view = (hold) => ({
    sessionId: hold.sessionId,
    holdTag: hold.holdTag,
    showtimeId: hold.showtimeId,
    bookingNumber: hold.bookingNumber,
    selectedSeats: hold.selectedSeats,
    adultTickets: hold.adultTickets,
    childTickets: hold.childTickets,
    expiresAt: hold.expiresAt,
    expiresIn: Math.max(0, Math.round((hold.expiresAt - Date.now()) / 1000)),
});

// The hold, if it exists, hasn't run out and belongs to this account.
async function ownedHold(sessionId, holder) {
    const hold = await BookingSessionService.getSession(sessionId);
    if (!hold) {
        throw new Error('Session not found');
    }
    if (hold.userId !== holder.userId) {
        throw new Error('Unauthorized');
    }
    return hold;
}

exports.ownedHold = ownedHold;

exports.createBookingSession = async function (body, holder) {
    validateSessionData(body);
    await validateShowtime(body.showtimeId);
    await assertSeatsNotBooked(body.showtimeId, body.selectedSeats);

    const hold = await BookingSessionService.createSession({
        showtimeId: body.showtimeId,
        bookingNumber: `BK${Date.now()}${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        selectedSeats: body.selectedSeats,
        adultTickets: body.adultTickets,
        childTickets: body.childTickets,
    }, holder);

    return { message: 'Booking session created successfully', holdSeconds: limits.HOLD_SECONDS, ...view(hold) };
};

exports.getBookingSession = async function (sessionId, holder) {
    return view(await ownedHold(sessionId, holder));
};

exports.updateBookingSession = async function (sessionId, body, holder) {
    validateSessionData(body);
    const hold = await ownedHold(sessionId, holder);

    if (body.showtimeId !== hold.showtimeId) {
        throw new Error('A hold covers one showing. Start a new one for a different showing.');
    }
    if (hold.bookingId) {
        throw new Error('This hold is already being paid for, so its seats can no longer change');
    }

    const before = new Set(hold.selectedSeats);
    const added = body.selectedSeats.filter((s) => !before.has(s));
    await assertSeatsNotBooked(hold.showtimeId, added);

    const updated = await BookingSessionService.updateSession(hold, {
        selectedSeats: body.selectedSeats,
        adultTickets: body.adultTickets,
        childTickets: body.childTickets,
    });

    return { message: 'Session updated successfully', ...view(updated) };
};

// Give the seats back straight away, for when someone leaves the page.
exports.deleteBookingSession = async function (sessionId, holder) {
    const hold = await ownedHold(sessionId, holder);
    await BookingSessionService.deleteSession(hold);
    if (hold.bookingId) {
        // An unpaid booking made from this hold goes with it
        await require('./BookingsService').cancelUnpaidBooking(hold.bookingId, holder.userId);
    }
};
