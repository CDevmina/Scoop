'use strict';

const utils = require('../utils/writer.js');
const Sessions = require('../service/SessionsService');
const { holderFrom } = require('../utils/clientKey');
const { statusFor } = require('../utils/errors');

const fail = (res, fallback) => (error) =>
    utils.writeJson(res, { message: error.message }, statusFor(error, fallback));

module.exports.createBookingSession = function createBookingSession(req, res, next) {
    holderFrom(req)
        .then((holder) => Sessions.createBookingSession(req.body, holder))
        .then((response) => utils.writeJson(res, response))
        .catch(fail(res, 400));
};

module.exports.getBookingSession = function getBookingSession(req, res, next, sessionId) {
    holderFrom(req)
        .then((holder) => Sessions.getBookingSession(sessionId, holder))
        .then((response) => utils.writeJson(res, response))
        .catch(fail(res, 404));
};

module.exports.updateBookingSession = function updateBookingSession(req, res, next, body, sessionId) {
    holderFrom(req)
        .then((holder) => Sessions.updateBookingSession(sessionId, body, holder))
        .then((response) => utils.writeJson(res, response))
        .catch(fail(res, 400));
};

module.exports.deleteBookingSession = function deleteBookingSession(req, res, next, sessionId) {
    holderFrom(req)
        .then((holder) => Sessions.deleteBookingSession(sessionId, holder))
        .then(() => utils.writeJson(res, null, 204))
        .catch(fail(res, 404));
};
