// canvas is installed without its binary (onlyBuiltDependencies), jsdom would
// load it and fail
require.cache[require.resolve('canvas')] = { loaded: true, exports: {} };

module.exports = require('jest-environment-jsdom');
