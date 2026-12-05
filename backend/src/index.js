'use strict';

var path = require('path');
var http = require('http');
var express = require('express');
var cors = require('cors');

var oas3Tools = require('oas3-tools');
var { connectDB } = require('./utils/mongoUtil');
var { verifyJWT, verifyAdminJWT } = require('./middleware/authMiddleware');
var { initializeSocket } = require('./utils/socketUtil');
var { limits } = require('./utils/rateLimit');

if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is not set. Copy .env.example to .env and fill it in.');
    process.exit(1);
}

var serverPort = process.env.NODE_PORT || 5001;
const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/frontrow';

// swaggerRouter configuration
var options = {
    routing: {
        controllers: path.join(__dirname, './controllers'),
    },
    openApiValidator: {
        validateSecurity: {
            handlers: {
                BearerAuth: verifyJWT,
                AdminAuth: verifyAdminJWT
            }
        }
    }
};

var expressAppConfig = oas3Tools.expressAppConfig(path.join(__dirname, 'api/openapi.yaml'), options);
var app = express();

// The API runs behind one proxy (Azure Container Apps ingress), which puts
// the caller's address last in X-Forwarded-For. Trusting exactly one hop
// makes req.ip that address, and a client can't spoof it by sending its own
// header. Set TRUST_PROXY=0 when nothing sits in front of the API.
var trustProxy = Number(process.env.TRUST_PROXY ?? 1);
if (!Number.isInteger(trustProxy) || trustProxy < 0) {
    console.error('TRUST_PROXY must be a whole number of proxy hops');
    process.exit(1);
}
app.set('trust proxy', trustProxy);

// Apply CORS middleware
app.use(cors({
    origin: process.env.FRONTEND_URL,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Per-address rate limits, checked before the API does any work
app.post('/auth/login', limits.login);
app.post('/auth/register', limits.register);
app.post('/booking/session', limits.holdCreate);
app.put('/booking/session/:sessionId', limits.holdChange);
app.delete('/booking/session/:sessionId', limits.holdChange);
app.post('/booking', limits.bookingCreate, limits.bookingDaily);
app.post('/booking/payment', limits.payment);

app.use(expressAppConfig.getApp());

// Initialize the MongoDB connection and start the server
connectDB(mongoUri).then(() => {
    const server = http.createServer(app);

    // Initialize Socket.IO
    initializeSocket(server);

    server.listen(serverPort, function () {
        console.log('Your server is listening on port %d (http://localhost:%d)', serverPort, serverPort);
        console.log('Swagger-ui is available on http://localhost:%d/docs', serverPort);
        console.log('Socket.IO is running on ws://localhost:%d', serverPort);
    });
}).catch(err => {
    console.error('Failed to start server', err);
});