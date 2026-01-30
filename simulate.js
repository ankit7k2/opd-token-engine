/**
 * Runs a single-day simulation with 3 doctors and mixed token sources.
 * Ensure the server (src/app.js) is running on port 3000.
 */
const axios = require('axios');
const BASE = process.env.BASE || 'http://127.0.0.1:3000';

async function run() {
  try {
    const docs = [];
    for (let i=1;i<=3;i++){
      const r = await axios.post(`${BASE}/doctors`, { name: `Dr ${i}` });
      docs.push(r.data);
    }

    const slotsMap = {};
    for (const d of docs) {
      slotsMap[d.id] = [];
      const s1 = await axios.post(`${BASE}/doctors/${d.id}/slots`, { start: "09:00", end: "10:00", capacity: 5, reservedEmergency: 1 });
      const s2 = await axios.post(`${BASE}/doctors/${d.id}/slots`, { start: "10:00", end: "11:00", capacity: 5, reservedEmergency: 1 });
      const s3 = await axios.post(`${BASE}/doctors/${d.id}/slots`, { start: "11:00", end: "12:00", capacity: 5, reservedEmergency: 1 });
      slotsMap[d.id].push(s1.data.id, s2.data.id, s3.data.id);
    }

    const sources = ["online","walkin","paid","followup"];
    const tokenIds = [];

    for (const d of docs) {
      for (const s of slotsMap[d.id]) {
        for (let i=0;i<4;i++) {
          const src = sources[Math.floor(Math.random()*sources.length)];
          const pid = `${d.id}-${s}-p${i}`;
          const r = await axios.post(`${BASE}/tokens`, { doctorId: d.id, slotId: s, patientId: pid, source: src });
          tokenIds.push(r.data.tokenId);
        }
      }
    }

    console.log('Initial allocation done.');

    // emergency insertion
    const e = await axios.post(`${BASE}/emergency`, { doctorId: docs[0].id, slotId: slotsMap[docs[0].id][0], patientId: 'emerg1' });
    console.log('Emergency result', e.data);

    // cancellations
    for (const t of tokenIds.slice(0,3)) {
      const r = await axios.post(`${BASE}/tokens/${t}/cancel`);
      console.log('Cancelled', t, r.data);
    }

    // late bookings
    for (let i=0;i<8;i++){
      const d = docs[Math.floor(Math.random()*docs.length)];
      const s = slotsMap[d.id][Math.floor(Math.random()*slotsMap[d.id].length)];
      const src = sources[Math.floor(Math.random()*sources.length)];
      const pid = `late-${i}`;
      const r = await axios.post(`${BASE}/tokens`, { doctorId: d.id, slotId: s, patientId: pid, source: src });
      console.log('Late booking', pid, '->', r.data);
    }

    // final status
    for (const d of docs) {
      for (const s of slotsMap[d.id]) {
        const r = await axios.get(`${BASE}/slots/${s}/tokens`);
        console.log(`Doctor ${d.name} slot ${s} assigned ${r.data.assignedTokens.length}`);
      }
    }

    const w = await axios.get(`${BASE}/waitlist`);
    console.log('Waitlist length', w.data.waitlist.length);
  } catch (err) {
    console.error(err.response ? err.response.data : err.message);
  }
}

run();