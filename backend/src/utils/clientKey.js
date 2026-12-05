'use strict';

const crypto = require('crypto');
const { getDB } = require('./mongoUtil');
const { ObjectId } = require('mongodb');

// A short keyed hash of the caller's address. Limits are counted against it
// and it is stored on bookings, so the raw IP never lands in Redis or Mongo.
function clientKeyFor(req) {
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update(ip).digest('hex').slice(0, 16);
}

// Who is asking, for the booking limits: the account, whether it is the
// shared demo account, and the address. Tokens issued before isDemo was put
// in the token fall back to a lookup.
async function holderFrom(req) {
  const user = req.user || {};
  if (!user.userId) {
    throw new Error('Unauthorized');
  }
  let isDemo = user.isDemo;
  if (typeof isDemo !== 'boolean') {
    const found = await getDB().collection('users').findOne(
      { _id: ObjectId.createFromHexString(String(user.userId)) },
      { projection: { isDemo: 1 } }
    );
    isDemo = Boolean(found && found.isDemo);
  }
  return { userId: String(user.userId), isDemo, clientKey: clientKeyFor(req) };
}

module.exports = { clientKeyFor, holderFrom };
