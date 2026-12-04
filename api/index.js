// Vercel serverless entry: every request is routed here and handled by the same code as server.js.
module.exports = require('../server.js').handler;
