import {
    createBookingSession,
    getBookingSession,
    updateBookingSession,
    deleteBookingSession,
} from './apiService';

// The server's seat hold for this tab. Its id stays in sessionStorage so a
// reload can find it again. The hold tag is what other visitors see in seat
// events, so this tab can tell its own seats apart.

const SESSION_KEY = 'bookingSessionId';
const TAG_KEY = 'bookingHoldTag';

const remember = (hold) => {
    sessionStorage.setItem(SESSION_KEY, hold.sessionId);
    sessionStorage.setItem(TAG_KEY, hold.holdTag);
};

export const getHoldTag = () => sessionStorage.getItem(TAG_KEY);
export const hasSession = () => Boolean(sessionStorage.getItem(SESSION_KEY));

/**
 * Create a new booking session (seat hold) and remember it for this tab.
 * @param {Object} sessionData - showtimeId, selectedSeats, adultTickets, childTickets
 * @returns {Promise<Object>} - The hold, including expiresAt (ms since epoch).
 */
export const createSession = async (sessionData) => {
    const response = await createBookingSession(sessionData);
    remember(response);
    return response;
};

/**
 * Retrieve this tab's booking session.
 * @returns {Promise<Object>} - The session details.
 */
export const fetchSession = async () => {
    const sessionId = sessionStorage.getItem(SESSION_KEY);
    if (!sessionId) {
        throw new Error('No booking session found');
    }
    return getBookingSession(sessionId);
};

/**
 * Update the seats on this tab's booking session.
 * @param {Object} sessionData - The data required to update the booking session.
 * @returns {Promise<Object>} - The updated session details.
 */
export const updateSession = async (sessionData) => {
    const sessionId = sessionStorage.getItem(SESSION_KEY);
    if (!sessionId) {
        throw new Error('No booking session found');
    }
    return updateBookingSession(sessionId, sessionData);
};

/**
 * Forget the session in this tab without telling the server, for when the
 * server has already ended it (after payment).
 */
export const clearSession = () => {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(TAG_KEY);
};

/**
 * Give the seats back to everyone else right away instead of waiting for the
 * hold to run out. Pass keepalive when the page is being closed.
 */
export const releaseSession = async ({ keepalive = false } = {}) => {
    const sessionId = sessionStorage.getItem(SESSION_KEY);
    clearSession();
    if (!sessionId) return;
    try {
        await deleteBookingSession(sessionId, { keepalive });
    } catch (error) {
        // The hold runs out on its own anyway
        console.error('Failed to release seat hold:', error);
    }
};
