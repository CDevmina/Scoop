'use strict';

// The auditorium the seat picker draws: rows A to J, seats 1 to 23, with
// aisles where seats 6, 12 and 18 would be. Kept in step with
// frontend/src/pages/Seats.jsx.

const ROWS = 'ABCDEFGHIJ'.split('');
const COLS = 23;
const AISLES = new Set([6, 12, 18]);

const ALL_SEATS = new Set(
  ROWS.flatMap((row) =>
    Array.from({ length: COLS }, (_, i) => i + 1)
      .filter((n) => !AISLES.has(n))
      .map((n) => `${row}${n}`)
  )
);

const CAPACITY = ALL_SEATS.size;

const isValidSeat = (seat) => typeof seat === 'string' && ALL_SEATS.has(seat);

module.exports = { CAPACITY, isValidSeat };
