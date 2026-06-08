require('dotenv').config();
const express = require('express');
const rateLimiterMiddleware = require('./middleware/rateLimiter');

const app = express();
const PORT = process.env.PORT || 3000;

// Tell Express to trust proxy headers from Vercel so it reads the correct client IP
app.set('trust proxy', true);

// Bind the distributed rate limiter globally to all incoming requests
app.use(rateLimiterMiddleware);

// Sample Base Route
app.get('/', (req, res) => {
    res.json({
        status: 'success',
        message: 'Welcome to your highly available secure API gateway!',
        hosting: 'Vercel Serverless Architecture'
    });
});

// Important for Serverless: only start the server listener if running locally
if (process.env.NODE_ENV !== 'production') {
    app.listen(PORT, () => {
        console.log(`Server listening locally at http://localhost:${PORT}`);
    });
}

// Export the app module for Vercel's engine wrapper
module.exports = app;