'use strict';

const { getDB } = require('../utils/mongoUtil');
const { ObjectId } = require('mongodb');
const { getSocketIO } = require('../utils/socketUtil');
const BookingSessionService = require('../utils/redisService');
const Sessions = require('./SessionsService');
const { activeBookingQuery } = require('../utils/bookingFilters');
const { LimitError } = require('../utils/errors');
const { CAPACITY } = require('../utils/seatLayout');
const limits = require('../config/limits');

const sameSeats = (a, b) => a.length === b.length && a.every((seat) => b.includes(seat));

const seatCount = (bookings) => bookings.reduce((sum, b) => sum + (b.seats ? b.seats.length : 0), 0);

// Per-showing booking caps: per address, per account (except the shared demo
// account), and for the demo account as a whole.
async function assertBookingCaps(db, showtimeId, seats, holder) {
  const bookings = db.collection('bookings');

  const fromClient = seatCount(await bookings.find(
    activeBookingQuery({ showtimeId, clientKey: holder.clientKey })
  ).toArray());
  if (fromClient + seats > limits.MAX_BOOKED_SEATS_PER_CLIENT_PER_SHOWTIME) {
    throw new LimitError(
      `You can book at most ${limits.MAX_BOOKED_SEATS_PER_CLIENT_PER_SHOWTIME} seats for one showing.`
    );
  }

  if (holder.isDemo) {
    const demoCap = Math.floor(CAPACITY * limits.MAX_DEMO_SHARE_PER_SHOWTIME);
    const fromDemo = seatCount(await bookings.find(
      activeBookingQuery({ showtimeId, isDemo: true })
    ).toArray());
    if (fromDemo + seats > demoCap) {
      throw new LimitError(
        'The demo account has booked as many seats for this showing as it can. Try another showing.'
      );
    }
  } else {
    const fromUser = seatCount(await bookings.find(
      activeBookingQuery({ showtimeId, userId: ObjectId.createFromHexString(holder.userId) })
    ).toArray());
    if (fromUser + seats > limits.MAX_BOOKED_SEATS_PER_USER_PER_SHOWTIME) {
      throw new LimitError(
        `You can book at most ${limits.MAX_BOOKED_SEATS_PER_USER_PER_SHOWTIME} seats for one showing.`
      );
    }
  }
}

/**
 * Create a new booking from a seat hold.
 *
 * The booking must name a live hold the caller owns, and cover exactly the
 * seats on it. It stays PENDING until paid, and stops blocking its seats when
 * the hold's time runs out.
 *
 * body Booking
 * holder { userId, isDemo, clientKey }
 * returns Booking
 **/
exports.createBooking = async function (body, holder) {
  const db = getDB();

  try {
    if (!body.sessionId) {
      throw new Error('Pick your seats first: a booking needs a seat hold');
    }
    if (!body.seats || !Array.isArray(body.seats) || body.seats.length === 0) {
      throw new Error('Seats cannot be empty');
    }

    const hold = await Sessions.ownedHold(body.sessionId, holder);
    if (hold.bookingId) {
      throw new Error('This hold has already been booked');
    }

    const seatNumbers = body.seats.map((s) => s && s.seatNumber);
    if (body.showtimeId !== hold.showtimeId || !sameSeats(seatNumbers, hold.selectedSeats)) {
      throw new Error('The booking must be for the seats on your hold');
    }

    const totalTickets = body.adultTickets + body.childTickets;
    if (totalTickets !== seatNumbers.length) {
      throw new Error(`Number of tickets (${totalTickets}) must match number of seats (${seatNumbers.length})`);
    }

    // The movie must be the one actually showing at this showtime
    const movie = await db.collection('movies').findOne({
      _id: ObjectId.createFromHexString(body.movieId),
      'cinemas.formats.showtimes.showtimeId': hold.showtimeId
    });
    if (!movie) {
      throw new Error('Invalid movie ID: Movie not found');
    }

    await assertBookingCaps(db, hold.showtimeId, seatNumbers.length, holder);

    const existingBookings = await db.collection('bookings').find(activeBookingQuery({
      showtimeId: hold.showtimeId,
      'seats.seatNumber': { $in: seatNumbers }
    })).toArray();
    if (existingBookings.length > 0) {
      throw new Error('One or more selected seats are already booked');
    }

    const booking = {
      bookingNumber: hold.bookingNumber,
      movieId: movie._id,
      userId: ObjectId.createFromHexString(holder.userId),
      showtimeId: hold.showtimeId,
      seats: seatNumbers.map((seatNumber) => ({ seatNumber })),
      adultTickets: body.adultTickets,
      childTickets: body.childTickets,
      amount: body.amount,
      status: 'PENDING',
      createdAt: new Date(),
      expiresAt: new Date(hold.expiresAt),
      sessionId: hold.sessionId,
      clientKey: holder.clientKey,
      isDemo: holder.isDemo,
      paypalOrderId: body.paypalOrderId || null
    };

    const result = await db.collection('bookings').insertOne(booking);
    await BookingSessionService.attachBooking(hold, result.insertedId.toString());
    const createdBooking = await db.collection('bookings').findOne({
      _id: result.insertedId
    });

    const io = getSocketIO();
    io.to(`showtime-${hold.showtimeId}`).emit('seats-booked', {
      seats: seatNumbers,
      showtimeId: hold.showtimeId,
      bookingId: createdBooking._id.toString()
    });

    return createdBooking;
  } catch (err) {
    const wrapped = new Error('Error creating booking: ' + err.message);
    wrapped.status = err.status;
    throw wrapped;
  }
};

/**
 * Cancel a booking that was never paid, when its hold is given up.
 **/
exports.cancelUnpaidBooking = async function (bookingId, userId) {
  await getDB().collection('bookings').updateOne(
    {
      _id: ObjectId.createFromHexString(bookingId),
      userId: ObjectId.createFromHexString(userId),
      status: 'PENDING'
    },
    { $set: { status: 'CANCELLED', updatedAt: new Date() } }
  );
};

/**
 * Process payment for a booking
 * Updates DB with payment details
 * body Payment
**/
exports.processPayment = async function (body, userId) {
  const db = getDB();

  try {
    // Find the booking
    const booking = await db.collection('bookings').findOne({
      bookingNumber: body.bookingNumber,
      userId: ObjectId.createFromHexString(userId)
    });

    if (!booking) {
      throw new Error('Booking not found or unauthorized');
    }

    if (booking.status !== 'PENDING') {
      throw new Error('Booking already processed');
    }

    // Seats are only kept for as long as the hold lasted
    if (!booking.expiresAt || booking.expiresAt <= new Date()) {
      await db.collection('bookings').updateOne(
        { _id: booking._id, status: 'PENDING' },
        { $set: { status: 'EXPIRED', updatedAt: new Date() } }
      );
      throw new Error('Your seat hold ran out before payment. Please pick your seats again.');
    }

    // Demo payments are only accepted when the server runs in demo mode
    if (body.paymentMethod === 'DEMO' && process.env.DEMO_MODE !== 'true') {
      throw new Error('Demo payments are disabled');
    }

    // Check payment status and PayPal order ID
    const isPaymentSuccessful = body.status === 'COMPLETED' && body.paypalOrderId;

    // Update booking status based on payment result. A paid booking keeps
    // its seats for good, so its expiry goes.
    await db.collection('bookings').updateOne(
      { _id: booking._id },
      {
        $set: {
          status: isPaymentSuccessful ? 'CONFIRMED' : 'FAILED',
          paypalOrderId: body.paypalOrderId,
          paymentMethod: body.paymentMethod,
          amount: body.amount,
          updatedAt: new Date()
        },
        ...(isPaymentSuccessful ? { $unset: { expiresAt: '' } } : {})
      }
    );

    // The hold has done its job. Its seats are booked now, so there's
    // nothing to announce.
    if (isPaymentSuccessful && booking.sessionId) {
      const hold = await BookingSessionService.getSession(booking.sessionId);
      if (hold) {
        await BookingSessionService.deleteSession(hold, { announce: false });
      }
    }

    return {
      paypalOrderId: body.paypalOrderId,
      bookingNumber: body.bookingNumber,
      amount: body.amount,
      paymentMethod: body.paymentMethod,
      status: isPaymentSuccessful ? 'COMPLETED' : 'FAILED',
      createdAt: new Date()
    };

  } catch (err) {
    throw new Error('Payment processing error: ' + err.message);
  }
};

/**
 * Get details for a specific showtime
 *
 * showtimeId String ID of the showtime
 * returns ShowtimeDetails
 **/
exports.getShowtimeDetails = async function (showtimeId) {
  const db = getDB();

  try {
    // Find the movie that contains the showtime
    const movie = await db.collection('movies').findOne({
      "cinemas.formats.showtimes.showtimeId": showtimeId
    });

    if (!movie) {
      throw new Error('Showtime not found');
    }

    // Extract showtime details
    let showtimeDetails;
    let cinemaLocation;
    let theatreType;
    let adultTicketPrice;
    let kidTicketPrice;

    movie.cinemas.forEach((cinema) => {
      cinema.formats.forEach((format) => {
        format.showtimes.forEach((showtime) => {
          if (showtime.showtimeId === showtimeId) {
            showtimeDetails = showtime;
            cinemaLocation = cinema.name;
            theatreType = format.type;
            adultTicketPrice = movie.adultTicketPrice;
            kidTicketPrice = movie.kidTicketPrice;
          }
        });
      });
    });

    if (!showtimeDetails) {
      throw new Error('Showtime details not found');
    }
    const bookings = await db.collection('bookings').find(
      activeBookingQuery({ showtimeId: showtimeId })
    ).toArray();

    const bookedSeats = bookings.flatMap(booking => booking.seats.map(seat => seat.seatNumber));

    // Seats other people are holding right now, so a fresh page shows them
    // as taken without waiting for the next socket event.
    const heldSeats = await BookingSessionService.heldSeats(showtimeId);

    return {
      showtimeId: showtimeId,
      movieId: movie._id.toString(),
      movieTitle: movie.title,
      cinemaLocation,
      theatreType,
      time: showtimeDetails.time,
      date: showtimeDetails.date,
      adultTicketPrice,
      kidTicketPrice,
      bookedSeats,
      heldSeats,
      tallBanner: movie.tallBanner
    };
  } catch (err) {
    throw new Error('Error fetching showtime details: ' + err.message);
  }
};

/**
 * Delete a specific booking
 *
 * bookingId String ID of the booking
 * userId String ID of the user
 * no response value expected for this operation
 **/
exports.deleteBooking = async function (bookingId, userId) {
  const db = getDB();
  try {
    const result = await db.collection('bookings').deleteOne({ _id: ObjectId.createFromHexString(bookingId), userId: ObjectId.createFromHexString(userId) });
    if (result.deletedCount === 0) {
      throw new Error('Booking not found or you do not have permission to delete this booking');
    }
  } catch (err) {
    throw new Error('Error deleting booking: ' + err.message);
  }
}

/**
 * Get details of a specific booking
 *
 * bookingId String ID of the booking
 * userId String ID of the user
 * returns Booking
 **/
exports.getBookingById = async function (bookingId, userId) {
  const db = getDB();
  try {
    const booking = await db.collection('bookings').findOne({ _id: ObjectId.createFromHexString(bookingId), userId: ObjectId.createFromHexString(userId) });
    if (!booking) {
      throw new Error('Booking not found or you do not have permission to view this booking');
    }
    return booking;
  } catch (err) {
    throw new Error('Error fetching booking: ' + err.message);
  }
}

/**
 * Get a list of bookings for a user
 *
 * userId String ID of the user
 * returns List
 **/
exports.getBookings = async function (userId) {
  const db = getDB();
  try {
    // Get all bookings for user
    const bookings = await db.collection('bookings').find({
      userId: ObjectId.createFromHexString(userId)
    }).toArray();

    // Process each booking to get full details
    const bookingHistory = await Promise.all(
      bookings.map(async (booking) => {
        // Find movie with this showtime
        const movie = await db.collection('movies').findOne({
          "cinemas.formats.showtimes.showtimeId": booking.showtimeId
        });

        // The movie can be gone (removed by an admin or a re-seed), so a
        // missing one leaves the details blank instead of failing the list.
        let movieTitle = movie ? movie.title || '' : '';
        let cinemaLocation = '';
        let theatreType = '';
        let showTime = '';
        let showDate = '';

        if (movie) {
          movie.cinemas.forEach((cinema) => {
            cinema.formats.forEach((format) => {
              format.showtimes.forEach((showtime) => {
                if (showtime.showtimeId === booking.showtimeId) {
                  cinemaLocation = cinema.name;
                  theatreType = format.type;
                  showTime = showtime.time;
                  showDate = showtime.date;
                }
              });
            });
          });
        }

        // Return formatted booking details
        return {
          bookingNumber: booking.bookingNumber,
          movieTitle,
          seats: booking.seats.map(seat => seat.seatNumber),
          amount: booking.amount,
          status: booking.status,
          createdAt: booking.createdAt,
          cinemaLocation,
          theatreType,
          showTime,
          showDate
        };
      })
    );

    return bookingHistory;
  } catch (err) {
    throw new Error('Error fetching bookings: ' + err.message);
  }
}


/**
 * Get payment history for a user
 *
 * userId String ID of the user
 * returns List
 **/
exports.getPaymentHistory = async function (userId) {
  const db = getDB();
  try {
    // Get all bookings for user
    const bookings = await db.collection('bookings').find({
      userId: ObjectId.createFromHexString(userId)
    }).toArray();

    // Process each booking to get full details
    const bookingHistory = await Promise.all(
      bookings.map(async (booking) => {
        // Find movie with this showtime
        const movie = await db.collection('movies').findOne({
          "cinemas.formats.showtimes.showtimeId": booking.showtimeId
        });

        const movieTitle = movie ? movie.title || '' : '';

        return {
          bookingNumber: booking.bookingNumber,
          movieTitle,
          bookingDate: booking.createdAt,
          paypalOrderId: booking.paypalOrderId || "",
          status: booking.status,
          seats: booking.seats,
          amount: booking.amount,
        };
      })
    );

    return bookingHistory;
  } catch (err) {
    throw new Error('Error fetching bookings: ' + err.message);
  }
}