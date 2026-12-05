const { getDB } = require('./mongoUtil');
const { activeBookingQuery } = require('./bookingFilters');
const { isValidSeat } = require('./seatLayout');
const limits = require('../config/limits');

const findShowtimeMovie = async (showtimeId) => {
    const movie = await getDB().collection('movies').findOne({
        "cinemas.formats.showtimes.showtimeId": showtimeId
    });
    if (!movie) {
        throw new Error('Invalid showtime ID: Showtime not found');
    }
    return movie;
};

const validateShowtime = async (showtimeId) => {
    await findShowtimeMovie(showtimeId);
    return true;
};

const isCount = (n) => Number.isInteger(n) && n >= 0;

// Checks a seat selection on its own, before anything touches the database.
const validateSessionData = (body) => {
    if (!body || typeof body.showtimeId !== 'string' || !body.showtimeId) {
        throw new Error('Showtime ID is required');
    }
    if (!Array.isArray(body.selectedSeats)) {
        throw new Error('Selected seats must be an array');
    }
    if (body.selectedSeats.length > limits.MAX_SEATS_PER_HOLD) {
        throw new Error(`Maximum ${limits.MAX_SEATS_PER_HOLD} seats allowed per booking`);
    }
    const bad = body.selectedSeats.find((seat) => !isValidSeat(seat));
    if (bad !== undefined) {
        throw new Error(`There is no seat ${JSON.stringify(bad)} in this auditorium`);
    }
    if (new Set(body.selectedSeats).size !== body.selectedSeats.length) {
        throw new Error('The same seat is listed twice');
    }
    if (!isCount(body.adultTickets) || !isCount(body.childTickets)) {
        throw new Error('Ticket counts must be whole numbers, zero or more');
    }
    if (body.adultTickets + body.childTickets !== body.selectedSeats.length) {
        throw new Error('Number of tickets must match number of selected seats');
    }
};

// Throws if any of these seats is already taken by a booking.
const assertSeatsNotBooked = async (showtimeId, seats) => {
    if (seats.length === 0) return;
    const existing = await getDB().collection('bookings').find(activeBookingQuery({
        showtimeId,
        'seats.seatNumber': { $in: seats },
    })).toArray();
    if (existing.length > 0) {
        throw new Error('One or more selected seats are already booked');
    }
};

module.exports = {
    findShowtimeMovie,
    validateShowtime,
    validateSessionData,
    assertSeatsNotBooked
};
