const { getDB } = require('../utils/mongoUtil');
const { ObjectId } = require('mongodb');
const BookingsService = require('../service/BookingsService');
const { getSocketIO } = require('../utils/socketUtil');

jest.mock('../utils/mongoUtil');
jest.mock('../utils/socketUtil');
jest.mock('../utils/redisClient', () => ({}));
jest.mock('../utils/redisService');

const Holds = require('../utils/redisService');

const MOVIE_ID = '60f1b7e7c50b02b4c8cfc047';
const USER_ID = '60f1b7e7c50b02b4c8cfc048';
const BOOKING_ID = '60f1b7e7c50b02b4c8cfc049';

describe('BookingsService', () => {
  let dbMock;
  let ioMock;
  let roomMock;

  beforeEach(() => {
    // Reset rather than clear, so a queued mockResolvedValueOnce from one
    // test can never leak into the next.
    jest.resetAllMocks();
    dbMock = {
      collection: jest.fn().mockReturnThis(),
      find: jest.fn().mockReturnThis(),
      findOne: jest.fn(),
      insertOne: jest.fn(),
      deleteOne: jest.fn(),
      updateOne: jest.fn(),
      toArray: jest.fn()
    };
    getDB.mockReturnValue(dbMock);

    roomMock = { emit: jest.fn() };
    ioMock = { to: jest.fn().mockReturnValue(roomMock) };
    getSocketIO.mockReturnValue(ioMock);
  });

  describe('createBooking', () => {
    const SESSION = 'hold_test';
    const holder = { userId: USER_ID, isDemo: false, clientKey: 'c1' };
    const body = {
      sessionId: SESSION,
      movieId: MOVIE_ID,
      showtimeId: 'st-1',
      seats: [{ seatNumber: 'A1' }, { seatNumber: 'A2' }],
      adultTickets: 1,
      childTickets: 1,
      amount: 2500
    };
    const EXPIRES_AT = Date.now() + 60_000;
    const liveHold = (overrides = {}) => ({
      sessionId: SESSION,
      userId: USER_ID,
      showtimeId: 'st-1',
      bookingNumber: 'BK1',
      selectedSeats: ['A2', 'A1'],
      expiresAt: EXPIRES_AT,
      ...overrides
    });

    beforeEach(() => {
      Holds.getSession.mockResolvedValue(liveHold());
      Holds.attachBooking.mockResolvedValue({});
    });

    it('stores a pending booking that runs out with the hold', async () => {
      const created = { _id: new ObjectId(BOOKING_ID), status: 'PENDING' };
      dbMock.findOne.mockResolvedValueOnce({ _id: new ObjectId(MOVIE_ID), title: 'Movie 1' });
      dbMock.toArray.mockResolvedValue([]);
      dbMock.insertOne.mockResolvedValueOnce({ insertedId: created._id });
      dbMock.findOne.mockResolvedValueOnce(created);

      const result = await BookingsService.createBooking(body, holder);

      expect(result).toBe(created);
      expect(dbMock.insertOne).toHaveBeenCalledWith(expect.objectContaining({
        bookingNumber: 'BK1',
        movieId: new ObjectId(MOVIE_ID),
        userId: ObjectId.createFromHexString(USER_ID),
        showtimeId: 'st-1',
        seats: body.seats,
        status: 'PENDING',
        sessionId: SESSION,
        clientKey: 'c1',
        isDemo: false,
        expiresAt: new Date(EXPIRES_AT),
        createdAt: expect.any(Date)
      }));
      expect(Holds.attachBooking).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION }), BOOKING_ID);
      expect(roomMock.emit).toHaveBeenCalledWith('seats-booked', {
        seats: ['A1', 'A2'],
        showtimeId: 'st-1',
        bookingId: BOOKING_ID
      });
    });

    it('needs a seat hold', async () => {
      await expect(BookingsService.createBooking({ ...body, sessionId: undefined }, holder))
        .rejects.toThrow('a booking needs a seat hold');
      expect(dbMock.insertOne).not.toHaveBeenCalled();
    });

    it('refuses a hold that has run out', async () => {
      Holds.getSession.mockResolvedValue(null);
      await expect(BookingsService.createBooking(body, holder)).rejects.toThrow('Session not found');
      expect(dbMock.insertOne).not.toHaveBeenCalled();
    });

    it("refuses someone else's hold", async () => {
      Holds.getSession.mockResolvedValue(liveHold({ userId: '60f1b7e7c50b02b4c8cfc04a' }));
      await expect(BookingsService.createBooking(body, holder)).rejects.toThrow('Unauthorized');
    });

    it('refuses seats that are not on the hold', async () => {
      await expect(BookingsService.createBooking(
        { ...body, seats: [{ seatNumber: 'A1' }, { seatNumber: 'J23' }] }, holder
      )).rejects.toThrow('The booking must be for the seats on your hold');
    });

    it('books a hold only once', async () => {
      Holds.getSession.mockResolvedValue(liveHold({ bookingId: BOOKING_ID }));
      await expect(BookingsService.createBooking(body, holder)).rejects.toThrow('already been booked');
    });

    it('rejects an empty seat list', async () => {
      await expect(BookingsService.createBooking({ ...body, seats: [] }, holder))
        .rejects.toThrow('Seats cannot be empty');
      expect(dbMock.insertOne).not.toHaveBeenCalled();
    });

    it('rejects a ticket count that does not match the seats', async () => {
      await expect(BookingsService.createBooking({ ...body, adultTickets: 2 }, holder))
        .rejects.toThrow('Number of tickets (3) must match number of seats (2)');
      expect(dbMock.insertOne).not.toHaveBeenCalled();
    });

    it('rejects a movie that is not showing at this showtime', async () => {
      dbMock.findOne.mockResolvedValueOnce(null);

      await expect(BookingsService.createBooking(body, holder))
        .rejects.toThrow('Invalid movie ID: Movie not found');
      expect(dbMock.findOne).toHaveBeenCalledWith({
        _id: ObjectId.createFromHexString(MOVIE_ID),
        'cinemas.formats.showtimes.showtimeId': 'st-1'
      });
    });

    it('caps seats per address for one showing', async () => {
      dbMock.findOne.mockResolvedValueOnce({ _id: new ObjectId(MOVIE_ID) });
      // 11 seats already booked from this address
      dbMock.toArray.mockResolvedValueOnce([{ seats: Array(11).fill({ seatNumber: 'x' }) }]);

      const err = await BookingsService.createBooking(body, holder).catch((e) => e);
      expect(err.message).toContain('You can book at most 12 seats for one showing');
      expect(err.status).toBe(429);
      expect(dbMock.insertOne).not.toHaveBeenCalled();
    });

    it('keeps the demo account to half a showing', async () => {
      dbMock.findOne.mockResolvedValueOnce({ _id: new ObjectId(MOVIE_ID) });
      dbMock.toArray
        .mockResolvedValueOnce([]) // this address
        .mockResolvedValueOnce([{ seats: Array(99).fill({ seatNumber: 'x' }) }]); // whole demo account

      await expect(BookingsService.createBooking(body, { ...holder, isDemo: true }))
        .rejects.toThrow('The demo account has booked as many seats for this showing as it can');
    });

    it('refuses seats that are already booked', async () => {
      dbMock.findOne.mockResolvedValueOnce({ _id: new ObjectId(MOVIE_ID) });
      dbMock.toArray
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ seats: [{ seatNumber: 'A1' }] }]);

      await expect(BookingsService.createBooking(body, holder))
        .rejects.toThrow('One or more selected seats are already booked');
      expect(dbMock.insertOne).not.toHaveBeenCalled();
      expect(roomMock.emit).not.toHaveBeenCalled();
    });
  });

  describe('processPayment', () => {
    const payment = {
      bookingNumber: 'BK1', paypalOrderId: 'DEMO-1', paymentMethod: 'PAYPAL', amount: 2500, status: 'COMPLETED'
    };
    const pending = (overrides = {}) => ({
      _id: new ObjectId(BOOKING_ID), status: 'PENDING', sessionId: 'hold_test',
      expiresAt: new Date(Date.now() + 60_000), ...overrides
    });

    it('confirms the booking for good and ends the hold quietly', async () => {
      const hold = { sessionId: 'hold_test' };
      dbMock.findOne.mockResolvedValueOnce(pending());
      Holds.getSession.mockResolvedValue(hold);

      const result = await BookingsService.processPayment(payment, USER_ID);

      expect(result.status).toBe('COMPLETED');
      expect(dbMock.updateOne).toHaveBeenCalledWith(
        { _id: new ObjectId(BOOKING_ID) },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'CONFIRMED' }),
          $unset: { expiresAt: '' }
        })
      );
      expect(Holds.deleteSession).toHaveBeenCalledWith(hold, { announce: false });
    });

    it('refuses to pay for a booking whose hold ran out', async () => {
      dbMock.findOne.mockResolvedValueOnce(pending({ expiresAt: new Date(Date.now() - 1) }));

      await expect(BookingsService.processPayment(payment, USER_ID))
        .rejects.toThrow('Your seat hold ran out before payment');
      expect(dbMock.updateOne).toHaveBeenCalledWith(
        { _id: new ObjectId(BOOKING_ID), status: 'PENDING' },
        { $set: expect.objectContaining({ status: 'EXPIRED' }) }
      );
    });

    it('refuses a booking that is no longer pending', async () => {
      dbMock.findOne.mockResolvedValueOnce(pending({ status: 'CANCELLED' }));
      await expect(BookingsService.processPayment(payment, USER_ID)).rejects.toThrow('Booking already processed');
    });
  });

  describe('deleteBooking', () => {
    it('deletes the user\'s own booking', async () => {
      dbMock.deleteOne.mockResolvedValue({ deletedCount: 1 });

      await BookingsService.deleteBooking(BOOKING_ID, USER_ID);
      expect(dbMock.collection).toHaveBeenCalledWith('bookings');
      expect(dbMock.deleteOne).toHaveBeenCalledWith({
        _id: ObjectId.createFromHexString(BOOKING_ID),
        userId: ObjectId.createFromHexString(USER_ID)
      });
    });

    it('throws if the booking is not found', async () => {
      dbMock.deleteOne.mockResolvedValue({ deletedCount: 0 });

      await expect(BookingsService.deleteBooking(BOOKING_ID, USER_ID))
        .rejects.toThrow('Booking not found or you do not have permission to delete this booking');
    });

    it('wraps database errors', async () => {
      dbMock.deleteOne.mockRejectedValue(new Error('Delete error'));

      await expect(BookingsService.deleteBooking(BOOKING_ID, USER_ID))
        .rejects.toThrow('Error deleting booking: Delete error');
    });
  });

  describe('getBookingById', () => {
    it('returns the booking when it belongs to the user', async () => {
      const booking = { seats: [{ seatNumber: 'A1' }] };
      dbMock.findOne.mockResolvedValue(booking);

      const result = await BookingsService.getBookingById(BOOKING_ID, USER_ID);
      expect(result).toEqual(booking);
      expect(dbMock.findOne).toHaveBeenCalledWith({
        _id: ObjectId.createFromHexString(BOOKING_ID),
        userId: ObjectId.createFromHexString(USER_ID)
      });
    });

    it('throws if the booking is not found', async () => {
      dbMock.findOne.mockResolvedValue(null);

      await expect(BookingsService.getBookingById(BOOKING_ID, USER_ID))
        .rejects.toThrow('Booking not found or you do not have permission to view this booking');
    });

    it('wraps database errors', async () => {
      dbMock.findOne.mockRejectedValue(new Error('Fetch error'));

      await expect(BookingsService.getBookingById(BOOKING_ID, USER_ID))
        .rejects.toThrow('Error fetching booking: Fetch error');
    });
  });

  describe('getBookings', () => {
    const movie = {
      title: 'Movie 1',
      cinemas: [{
        name: 'Colombo City',
        formats: [{ type: 'IMAX', showtimes: [{ showtimeId: 'st-1', time: '18:00', date: '2026-12-05' }] }]
      }]
    };
    const booking = {
      bookingNumber: 'FR-1001',
      showtimeId: 'st-1',
      seats: [{ seatNumber: 'A1' }, { seatNumber: 'A2' }],
      amount: 2500,
      status: 'CONFIRMED',
      createdAt: new Date('2026-12-01T10:00:00Z')
    };

    it('returns the user\'s bookings with showtime details', async () => {
      dbMock.toArray.mockResolvedValue([booking]);
      dbMock.findOne.mockResolvedValue(movie);

      const result = await BookingsService.getBookings(USER_ID);
      expect(dbMock.find).toHaveBeenCalledWith({ userId: ObjectId.createFromHexString(USER_ID) });
      expect(result).toEqual([{
        bookingNumber: 'FR-1001',
        movieTitle: 'Movie 1',
        seats: ['A1', 'A2'],
        amount: 2500,
        status: 'CONFIRMED',
        createdAt: booking.createdAt,
        cinemaLocation: 'Colombo City',
        theatreType: 'IMAX',
        showTime: '18:00',
        showDate: '2026-12-05'
      }]);
    });

    it('still lists a booking whose movie has since been removed', async () => {
      dbMock.toArray.mockResolvedValue([booking]);
      dbMock.findOne.mockResolvedValue(null);

      const result = await BookingsService.getBookings(USER_ID);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ bookingNumber: 'FR-1001', movieTitle: '', seats: ['A1', 'A2'] });
    });

    it('wraps database errors', async () => {
      dbMock.toArray.mockRejectedValue(new Error('Fetch error'));

      await expect(BookingsService.getBookings(USER_ID))
        .rejects.toThrow('Error fetching bookings: Fetch error');
    });
  });

  describe('getPaymentHistory', () => {
    it('still lists a payment whose movie has since been removed', async () => {
      dbMock.toArray.mockResolvedValue([{
        bookingNumber: 'FR-1001',
        showtimeId: 'st-1',
        seats: [{ seatNumber: 'A1' }],
        amount: 1500,
        status: 'CONFIRMED',
        createdAt: new Date('2026-12-01T10:00:00Z')
      }]);
      dbMock.findOne.mockResolvedValue(null);

      const result = await BookingsService.getPaymentHistory(USER_ID);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ bookingNumber: 'FR-1001', movieTitle: '' });
    });
  });
});
