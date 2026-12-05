'use strict';

jest.mock('../utils/redisClient', () => require('./fakeRedis').createFakeRedis());
jest.mock('../utils/mongoUtil');

const redis = require('../utils/redisClient');
const { rateLimit } = require('../utils/rateLimit');
const { clientKeyFor } = require('../utils/clientKey');

const fakeRes = () => {
  const res = { headers: {} };
  res.set = jest.fn((k, v) => { res.headers[k] = v; return res; });
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('rateLimit', () => {
  let now = 1_800_000_000_000;
  beforeEach(() => jest.spyOn(Date, 'now').mockImplementation(() => now));
  afterEach(() => jest.restoreAllMocks());

  it('lets requests through up to the limit, then answers 429 with Retry-After', async () => {
    const limit = rateLimit({ name: 't1', max: 3, windowSeconds: 60 });
    const req = { ip: '203.0.113.7' };
    const next = jest.fn();

    for (let i = 0; i < 3; i += 1) await limit(req, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(3);

    const res = fakeRes();
    await limit(req, res, next);
    expect(next).toHaveBeenCalledTimes(3);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.headers['Retry-After']).toBe('60');
  });

  it('counts each address on its own and starts again after the window', async () => {
    const limit = rateLimit({ name: 't2', max: 1, windowSeconds: 60 });
    const next = jest.fn();

    await limit({ ip: '203.0.113.1' }, fakeRes(), next);
    await limit({ ip: '203.0.113.2' }, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(2);

    await limit({ ip: '203.0.113.1' }, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(2);

    now += 61_000;
    await limit({ ip: '203.0.113.1' }, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('lets the request through if Redis fails', async () => {
    jest.spyOn(redis, 'incr').mockRejectedValueOnce(new Error('down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const next = jest.fn();
    await rateLimit({ name: 't3', max: 1, windowSeconds: 60 })({ ip: '203.0.113.9' }, fakeRes(), next);
    expect(next).toHaveBeenCalled();
  });

  it('never keeps the raw address in its keys', async () => {
    await rateLimit({ name: 't4', max: 5, windowSeconds: 60 })({ ip: '198.51.100.23' }, fakeRes(), jest.fn());
    const keys = redis._keys().filter((k) => k.startsWith('rl:t4:'));
    expect(keys).toEqual([`rl:t4:${clientKeyFor({ ip: '198.51.100.23' })}`]);
    expect(keys[0]).not.toContain('198.51.100.23');
  });
});
