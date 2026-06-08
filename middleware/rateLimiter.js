const Redis = require('ioredis');

// Initialize the Redis client using the environment variable string
const redis = new Redis(process.env.REDIS_URL);

// Set your rate-limiting rules
const WINDOW_SIZE_IN_SECONDS = 60; // 1-minute tracking window
const MAX_LIMIT = 100;             // Max requests allowed per window

// Atomic Lua Script for Sliding Window Counter
// KEYS[1]: The unique user identifier key (e.g., ratelimit:192.168.1.1)
// ARGV[1]: Current Unix timestamp (in seconds)
// ARGV[2]: Window size configuration (60)
// ARGV[3]: Maximum request threshold (100)
const slidingWindowLuaScript = `
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  
  local clearBefore = now - window
  
  -- Step 1: Remove timestamps older than the current 60-second window
  redis.call('ZREMRANGEBYSCORE', key, 0, clearBefore)
  
  -- Step 2: Fetch total remaining items inside this user's current window
  local currentRequests = redis.call('ZCARD', key)
  
  -- Step 3: Check if user is within the acceptable limit
  if currentRequests < limit then
    -- Add current execution timestamp to the sorted set
    redis.call('ZADD', key, now, now)
    -- Extend lifespan of the key so it cleans itself up automatically
    redis.call('EXPIRE', key, window)
    return {1, limit - currentRequests - 1, now + window}
  else
    -- Limit is breached. Fetch the oldest element to figure out when it resets
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local resetTime = now + window
    if oldest[2] then
      resetTime = tonumber(oldest[2]) + window
    end
    return {0, 0, resetTime}
  end
`;

// Teach ioredis our new script command
redis.defineCommand('performRateLimit', {
    numberOfKeys: 1,
    lua: slidingWindowLuaScript
});

const rateLimiterMiddleware = async (req, res, next) => {
    // Use client IP address as the unique identifier.
    // We check 'x-forwarded-for' first because Vercel acts as a reverse proxy.
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const key = `ratelimit:${ip}`;
    const now = Math.floor(Date.now() / 1000);

    try {
        // Run the script atomically inside Upstash Redis
        // returns: [ allowed_status (0 or 1), remaining_tokens, reset_timestamp ]
        const [allowed, remaining, resetTime] = await redis.performRateLimit(
            key,
            now,
            WINDOW_SIZE_IN_SECONDS,
            MAX_LIMIT
        );

        // Inject standard HTTP security headers into the response
        res.setHeader('X-RateLimit-Limit', MAX_LIMIT);
        res.setHeader('X-RateLimit-Remaining', remaining);
        res.setHeader('X-RateLimit-Reset', resetTime);

        if (allowed === 1) {
            // User is under the limit, proceed to the actual API route
            return next();
        } else {
            // User has breached limit. Block request immediately
            const retryAfter = resetTime - now;
            res.setHeader('Retry-After', retryAfter > 0 ? retryAfter : 1);
            return res.status(429).json({
                error: 'Too Many Requests',
                message: `Rate limit exceeded. Please wait ${retryAfter} seconds before trying again.`
            });
        }
    } catch (error) {
        console.error('Rate Limiter Error Context:', error);
        // Fail-safe: if cloud database goes down, do not crash the user experience
        return next();
    }
};

module.exports = rateLimiterMiddleware;