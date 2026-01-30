/**
 * Core allocation logic using in-memory stores.
 * Synchronous-ish with a simple mutex to avoid race conditions in single-process.
 *
 * Priorities: lower number == higher priority
 * emergency: 0, paid:1, followup:2, online:3, walkin:4
 *
 * Behavior:
 * - Enforce slot.capacity
 * - Reserve reservedEmergency slots for emergencies
 * - Preempt lower-priority tokens
 * - Try nearby slots (LOOK_WINDOW) if requested slot full
 * - Waitlist otherwise
 */

const { slots, tokens, waitlist, makeId } = require('./models');

const PRIORITY = { emergency: 0, paid: 1, followup: 2, online: 3, walkin: 4 };
const LOOK_WINDOW = 1;

// Simple async mutex for Node single-process concurrency safety
let lockPromise = Promise.resolve();
function mutexRun(fn) {
  lockPromise = lockPromise.then(() => fn()).catch(() => fn());
  return lockPromise;
}

function nowIso() {
  return new Date().toISOString();
}

function slotAssignedObjects(slot) {
  // Return array of token objects assigned to this slot with status 'assigned'
  return (slot.allocatedTokens || []).map(id => tokens.get(id)).filter(Boolean).filter(t => t.status === 'assigned');
}

async function allocateToken(token) {
  // Wrap in mutex to avoid concurrent allocation races
  return mutexRun(async () => {
    const slot = slots.get(token.slotId);
    if (!slot) throw new Error('slot not found');

    const assignedObjs = slotAssignedObjects(slot);
    const assignedCount = assignedObjs.length;
    const emergencyAssigned = assignedObjs.filter(a => a.source === 'emergency').length;
    const available = slot.capacity - assignedCount;
    const reservedLeft = Math.max(0, (slot.reservedEmergency || 0) - emergencyAssigned);
    const srcPriority = token.priority;

    // Direct assign if capacity (and not using reserved emergency if non-emergency)
    if (available > 0 && !(srcPriority !== PRIORITY.emergency && available <= reservedLeft)) {
      slot.allocatedTokens = slot.allocatedTokens || [];
      slot.allocatedTokens.push(token.id);
      token.status = 'assigned';
      token.lastUpdated = nowIso();
      tokens.set(token.id, token);
      return { result: 'assigned', slotId: slot.id };
    }

    // Try preempting a lower-priority token in same slot
    const preemptCandidates = assignedObjs.filter(a => a.priority > srcPriority)
      .sort((a,b) => b.priority - a.priority); // worst priority first

    if (preemptCandidates.length > 0) {
      const toBump = preemptCandidates[0];
      // remove bumped token from slot
      slot.allocatedTokens = (slot.allocatedTokens || []).filter(id => id !== toBump.id);
      toBump.status = 'bumped';
      toBump.lastUpdated = nowIso();
      tokens.set(toBump.id, toBump);
      // waitlist bumped token
      waitlist.push({ tokenId: toBump.id, requestedSlotId: slot.id, priority: toBump.priority, createdAt: nowIso() });

      // assign incoming token
      slot.allocatedTokens.push(token.id);
      token.status = 'assigned';
      token.lastUpdated = nowIso();
      tokens.set(token.id, token);
      return { result: 'assigned_preempt', bumped: toBump.id, slotId: slot.id };
    }

    // Try nearby slots for same doctor
    const doctorSlots = Array.from(slots.values()).filter(s => s.doctorId === slot.doctorId)
      .sort((a,b) => a.start.localeCompare(b.start));
    const idx = doctorSlots.findIndex(s => s.id === slot.id);
    if (idx >= 0) {
      for (let offset = 1; offset <= LOOK_WINDOW; offset++) {
        const candidates = [idx + offset, idx - offset];
        for (const ci of candidates) {
          if (ci >= 0 && ci < doctorSlots.length) {
            const cand = doctorSlots[ci];
            const cAssigned = slotAssignedObjects(cand);
            const cAssignedCount = cAssigned.length;
            const cEmergencyAssigned = cAssigned.filter(a => a.source === 'emergency').length;
            const cAvailable = cand.capacity - cAssignedCount;
            const cReservedLeft = Math.max(0, (cand.reservedEmergency||0) - cEmergencyAssigned);
            if (cAvailable > 0 && !(srcPriority !== PRIORITY.emergency && cAvailable <= cReservedLeft)) {
              // move token to this candidate slot
              token.slotId = cand.id;
              token.status = 'assigned';
              token.lastUpdated = nowIso();
              tokens.set(token.id, token);
              cand.allocatedTokens = cand.allocatedTokens || [];
              cand.allocatedTokens.push(token.id);
              return { result: 'assigned_other_slot', slotId: cand.id };
            }
          }
        }
      }
    }

    // Else waitlist
    token.status = 'waitlisted';
    token.lastUpdated = nowIso();
    tokens.set(token.id, token);
    waitlist.push({ tokenId: token.id, requestedSlotId: slot.id, priority: token.priority, createdAt: nowIso() });
    return { result: 'waitlisted' };
  });
}

async function emergencyInsert({ doctorId, slotId, patientId }) {
  return mutexRun(async () => {
    const slot = slots.get(slotId);
    if (!slot) throw new Error('slot not found');
    const token = {
      id: makeTokenId(),
      patientId,
      doctorId,
      slotId,
      source: 'emergency',
      priority: PRIORITY.emergency,
      status: 'created',
      createdAt: nowIso(),
      lastUpdated: nowIso()
    };
    tokens.set(token.id, token);

    const assignedObjs = slotAssignedObjects(slot);
    const available = slot.capacity - assignedObjs.length;

    if (available > 0) {
      slot.allocatedTokens = slot.allocatedTokens || [];
      slot.allocatedTokens.push(token.id);
      token.status = 'assigned';
      token.lastUpdated = nowIso();
      tokens.set(token.id, token);
      return { result: 'assigned', tokenId: token.id, slotId };
    }

    // preempt worst priority
    const preempt = assignedObjs.sort((a,b) => b.priority - a.priority)[0];
    if (preempt) {
      slot.allocatedTokens = slot.allocatedTokens.filter(id => id !== preempt.id);
      preempt.status = 'bumped';
      preempt.lastUpdated = nowIso();
      tokens.set(preempt.id, preempt);
      waitlist.push({ tokenId: preempt.id, requestedSlotId: slot.id, priority: preempt.priority, createdAt: nowIso() });

      slot.allocatedTokens.push(token.id);
      token.status = 'assigned';
      token.lastUpdated = nowIso();
      tokens.set(token.id, token);
      return { result: 'assigned_preempt', tokenId: token.id, bumped: preempt.id, slotId: slot.id };
    }

    // fallback waitlist
    token.status = 'waitlisted';
    tokens.set(token.id, token);
    waitlist.push({ tokenId: token.id, requestedSlotId: slot.id, priority: token.priority, createdAt: nowIso() });
    return { result: 'waitlisted', tokenId: token.id };
  });
}

function makeTokenId() {
  return makeId('tok');
}

async function cancelToken(tokenId) {
  return mutexRun(async () => {
    const token = tokens.get(tokenId);
    if (!token) throw new Error('token not found');
    if (token.status === 'cancelled' || token.status === 'completed') return { status: 'already_' + token.status };
    const prev = token.status;
    token.status = 'cancelled';
    token.lastUpdated = nowIso();
    tokens.set(token.id, token);

    if (prev === 'assigned') {
      const slot = slots.get(token.slotId);
      if (slot) {
        slot.allocatedTokens = (slot.allocatedTokens || []).filter(id => id !== token.id);
        // try promote waitlist for this slot
        const promoted = promoteWaitlistForSlot(slot.id);
        return { status: 'cancelled', promoted };
      }
    }
    // remove from waitlist if present
    for (let i = waitlist.length - 1; i >= 0; i--) {
      if (waitlist[i].tokenId === token.id) waitlist.splice(i,1);
    }
    return { status: 'cancelled' };
  });
}

async function markNoShow(tokenId) {
  return mutexRun(async () => {
    const token = tokens.get(tokenId);
    if (!token) throw new Error('token not found');
    if (token.status !== 'assigned') return { status: 'not_assigned' };
    token.status = 'no_show';
    token.lastUpdated = nowIso();
    tokens.set(token.id, token);

    const slot = slots.get(token.slotId);
    if (slot) {
      slot.allocatedTokens = (slot.allocatedTokens || []).filter(id => id !== token.id);
      const promoted = promoteWaitlistForSlot(slot.id);
      return { status: 'no_show', promoted };
    }
    return { status: 'no_show' };
  });
}

function promoteWaitlistForSlot(slotId) {
  // synchronous scan: pick highest priority then FIFO
  const slot = slots.get(slotId);
  if (!slot) return [];
  const promoted = [];
  let capacityLeft = slot.capacity - slotAssignedObjects(slot).length;
  if (capacityLeft <= 0) return promoted;

  // filter entries for this slot and sort by priority then createdAt
  const candidates = waitlist
    .filter(w => w.requestedSlotId === slotId)
    .sort((a,b) => a.priority - b.priority || (a.createdAt < b.createdAt ? -1 : 1));

  for (const entry of candidates) {
    if (capacityLeft <= 0) break;
    const tok = tokens.get(entry.tokenId);
    if (!tok || ['cancelled','assigned'].includes(tok.status)) {
      // remove stale entry
      const idx = waitlist.findIndex(w => w.tokenId === entry.tokenId && w.requestedSlotId === entry.requestedSlotId);
      if (idx !== -1) waitlist.splice(idx,1);
      continue;
    }
    // assign
    tok.status = 'assigned';
    tok.lastUpdated = nowIso();
    tokens.set(tok.id, tok);
    slot.allocatedTokens = slot.allocatedTokens || [];
    slot.allocatedTokens.push(tok.id);
    // remove entry from waitlist
    const idx = waitlist.findIndex(w => w.tokenId === entry.tokenId && w.requestedSlotId === entry.requestedSlotId);
    if (idx !== -1) waitlist.splice(idx,1);
    promoted.push(tok.id);
    capacityLeft--;
  }
  return promoted;
}

module.exports = {
  PRIORITY,
  allocateToken,
  emergencyInsert,
  cancelToken,
  markNoShow,
  promoteWaitlistForSlot,
  mutexRun
};