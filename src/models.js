const { v4: uuidv4 } = require('uuid');

const doctors = new Map();
const slots = new Map();
const tokens = new Map();
const waitlist = []; // list of { tokenId, requestedSlotId, priority, createdAt }

function makeId(prefix = '') {
  return prefix ? `${prefix}_${uuidv4().slice(0,8)}` : uuidv4();
}

module.exports = {
  doctors,
  slots,
  tokens,
  waitlist,
  makeId
};
