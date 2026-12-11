// Desktop PIN lock: shared logic (src/core/security-core.js) + Node scrypt hashing.
const nodeCrypto = require('crypto');
const core = require('../core/security-core');

const crypto = {
  hashPin: async (pin, salt) => nodeCrypto.scryptSync(String(pin), salt, 32).toString('hex'),
  randomSalt: () => nodeCrypto.randomBytes(16).toString('hex'),
  equalHex(a, b) {
    const x = Buffer.from(String(a), 'hex');
    const y = Buffer.from(String(b), 'hex');
    return x.length === y.length && x.length > 0 && nodeCrypto.timingSafeEqual(x, y);
  },
};

const createSecurity = (opts) => core.createSecurity({ ...opts, crypto });

module.exports = { createSecurity, isWeakPin: core.isWeakPin };
