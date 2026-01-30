/**
 * Express server exposing the allocation APIs.
 * In-memory backend suitable for assignment / local runs.
 */
const express = require('express');
const bodyParser = require('body-parser');
const { doctors, slots, tokens, waitlist, makeId } = require('./models');
const allocation = require('./allocation');

const app = express();
app.use(bodyParser.json());

function nowIso(){ return new Date().toISOString(); }

// Create doctor
app.post('/doctors', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const id = makeId('doc');
  const d = { id, name, createdAt: nowIso() };
  doctors.set(id, d);
  res.json(d);
});

// Create slot for doctor
app.post('/doctors/:doctorId/slots', (req, res) => {
  const { doctorId } = req.params;
  const { start, end, capacity, reservedEmergency = 0 } = req.body;
  if (!doctors.has(doctorId)) return res.status(404).json({ error: 'doctor not found' });
  if (!start || !end || !capacity) return res.status(400).json({ error: 'start,end,capacity required' });
  const id = makeId('slot');
  const s = { id, doctorId, start, end, capacity, reservedEmergency, allocatedTokens: [], createdAt: nowIso() };
  slots.set(id, s);
  res.json(s);
});

// List slots for doctor
app.get('/doctors/:doctorId/slots', (req, res) => {
  const { doctorId } = req.params;
  const list = Array.from(slots.values()).filter(s => s.doctorId === doctorId);
  res.json(list);
});

// Request token
app.post('/tokens', async (req, res) => {
  try {
    const { doctorId, slotId, patientId, source } = req.body;
    if (!doctorId || !slotId || !patientId || !source) return res.status(400).json({ error: 'doctorId, slotId, patientId, source required' });
    if (!doctors.has(doctorId)) return res.status(404).json({ error: 'doctor not found' });
    if (!slots.has(slotId)) return res.status(404).json({ error: 'slot not found' });
    if (!(source in allocation.PRIORITY)) return res.status(400).json({ error: 'unknown source' });

    const id = makeId('tok');
    const token = {
      id,
      patientId,
      doctorId,
      slotId,
      source,
      priority: allocation.PRIORITY[source],
      status: 'created',
      createdAt: nowIso(),
      lastUpdated: nowIso()
    };
    tokens.set(id, token);
    const result = await allocation.allocateToken(token);
    res.json({ tokenId: id, status: token.status, allocResult: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Emergency insert
app.post('/emergency', async (req, res) => {
  try {
    const { doctorId, slotId, patientId } = req.body;
    if (!doctorId || !slotId || !patientId) return res.status(400).json({ error: 'doctorId, slotId, patientId required' });
    if (!doctors.has(doctorId)) return res.status(404).json({ error: 'doctor not found' });
    if (!slots.has(slotId)) return res.status(404).json({ error: 'slot not found' });
    const out = await allocation.emergencyInsert({ doctorId, slotId, patientId });
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cancel token
app.post('/tokens/:tokenId/cancel', async (req, res) => {
  try {
    const { tokenId } = req.params;
    if (!tokens.has(tokenId)) return res.status(404).json({ error: 'token not found' });
    const out = await allocation.cancelToken(tokenId);
    res.json(out);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// No-show
app.post('/tokens/:tokenId/no_show', async (req, res) => {
  try {
    const { tokenId } = req.params;
    if (!tokens.has(tokenId)) return res.status(404).json({ error: 'token not found' });
    const out = await allocation.markNoShow(tokenId);
    res.json(out);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get tokens for a slot
app.get('/slots/:slotId/tokens', (req, res) => {
  const { slotId } = req.params;
  if (!slots.has(slotId)) return res.status(404).json({ error: 'slot not found' });
  const slot = slots.get(slotId);
  const assigned = (slot.allocatedTokens || []).map(id => tokens.get(id)).filter(Boolean).filter(t => t.status === 'assigned');
  res.json({ slot, assignedTokens: assigned });
});

// Get waitlist
app.get('/waitlist', (req, res) => {
  res.json({ waitlist });
});

// Simple health
app.get('/health', (req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));