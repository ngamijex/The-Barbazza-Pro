import { Router } from "express";
import { z } from "zod";
import { allow, requireAuth } from "./auth";
import { isoDate, num, query } from "./db";

export const attendanceRoutes = Router();

const SHOP_LAT = -1.973968;
const SHOP_LNG = 30.076797;
const SHOP_RADIUS_M = 150;
const FINE_AMOUNT = 1000;
const FACE_MATCH_MAX = 0.6;
const ARRIVAL_HOUR = 9;
/** Fines stay off until the owner asks to turn them on. */
const ATTENDANCE_FINES_ON = false;

function kigaliParts(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Kigali",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  ) as Record<string, string>;
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function metersBetween(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const earth = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(a)));
}

function faceDistance(left: number[], right: number[]) {
  if (left.length !== 128 || right.length !== 128) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < 128; i += 1) {
    const delta = left[i] - right[i];
    sum += delta * delta;
  }
  return Math.sqrt(sum);
}

function readDescriptor(value: unknown): number[] | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    raw = Object.values(raw as Record<string, unknown>);
  }
  if (!Array.isArray(raw) || raw.length !== 128) return null;
  const numbers = raw.map((item) => Number(item));
  if (numbers.some((item) => !Number.isFinite(item))) return null;
  return numbers;
}

function readPlace(lat: unknown, lng: unknown, accuracy: unknown) {
  const latitude = Number(lat);
  const longitude = Number(lng);
  const accuracyM = Number(accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { error: "Turn on location so the shop can see you are here." };
  }
  if (Number.isFinite(accuracyM) && accuracyM > 800) {
    return { error: "Location is not accurate enough. Step outside or try again." };
  }
  const distance = metersBetween(latitude, longitude, SHOP_LAT, SHOP_LNG);
  const slack = Number.isFinite(accuracyM) ? Math.min(Math.max(accuracyM, 0), 120) : 0;
  if (distance > SHOP_RADIUS_M + slack) {
    return { error: `You must be at Barbazza to clock in. This phone is about ${Math.round(distance)} m away.`, distance };
  }
  return { latitude, longitude, distance };
}

async function attendanceStart() {
  const rows = await query<{ meta_value: string }>(
    `SELECT meta_value FROM app_meta WHERE meta_key = 'attendance_started_on'`
  );
  return rows[0]?.meta_value || kigaliParts().date;
}

function eachDate(start: string, end: string) {
  const dates: string[] = [];
  const cursor = new Date(`${start}T12:00:00Z`);
  const last = new Date(`${end}T12:00:00Z`);
  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

/** After 9:00, a missing or late clock-in becomes a 1,000 fine unless the manager excused that day. */
export async function settleAttendanceFines() {
  if (!ATTENDANCE_FINES_ON) {
    await query(`UPDATE barber_attendance_fines SET waived = TRUE WHERE waived = FALSE`);
    return;
  }
  const now = kigaliParts();
  const start = await attendanceStart();
  const pastDeadline = now.hour > ARRIVAL_HOUR || (now.hour === ARRIVAL_HOUR && (now.minute > 0 || now.second > 0));
  const previous = new Date(`${now.date}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const lastDay = pastDeadline ? now.date : previous.toISOString().slice(0, 10);
  if (lastDay < start) return;

  const barbers = await query<{ barber_id: number; hire_date: string | null }>(
    `SELECT barber_id, hire_date FROM barbers WHERE is_active = TRUE`
  );
  const dates = eachDate(start, lastDay);
  for (const barber of barbers) {
    const hired = barber.hire_date ? isoDate(barber.hire_date) : start;
    for (const day of dates) {
      if (day < hired) continue;
      const [excuse, clock, fine] = await Promise.all([
        query<{ kind: string }>(
          `SELECT kind FROM barber_attendance_excuses WHERE barber_id = $1 AND work_date = $2`,
          [barber.barber_id, day]
        ),
        query<{ clock_in_at: string | null; late: boolean }>(
          `SELECT clock_in_at, late FROM barber_attendance WHERE barber_id = $1 AND work_date = $2`,
          [barber.barber_id, day]
        ),
        query<{ fine_id: number; waived: boolean }>(
          `SELECT fine_id, waived FROM barber_attendance_fines WHERE barber_id = $1 AND work_date = $2`,
          [barber.barber_id, day]
        ),
      ]);
      const onTime = Boolean(clock[0]?.clock_in_at) && clock[0]?.late === false;
      const excused = excuse.length > 0;
      if (excused || onTime) {
        if (fine[0] && !fine[0].waived) {
          await query(`UPDATE barber_attendance_fines SET waived = TRUE WHERE fine_id = $1`, [fine[0].fine_id]);
        }
        continue;
      }
      if (!fine[0]) {
        await query(
          `INSERT INTO barber_attendance_fines (barber_id, work_date, amount, waived)
           VALUES ($1, $2, $3, FALSE)
           ON CONFLICT (barber_id, work_date) DO NOTHING`,
          [barber.barber_id, day, FINE_AMOUNT]
        );
      } else if (fine[0].waived) {
        await query(`UPDATE barber_attendance_fines SET waived = FALSE, amount = $2 WHERE fine_id = $1`, [
          fine[0].fine_id,
          FINE_AMOUNT,
        ]);
      }
    }
  }
}

export async function attendanceFineTotal(barberId: number, year: number, month: number) {
  await settleAttendanceFines();
  const rows = await query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM barber_attendance_fines
     WHERE barber_id = $1
       AND waived = FALSE
       AND EXTRACT(YEAR FROM work_date) = $2
       AND EXTRACT(MONTH FROM work_date) = $3`,
    [barberId, year, month]
  );
  return num(rows[0]?.total);
}

attendanceRoutes.get("/attendance/me", requireAuth, allow("barber"), async (req, res) => {
  const barberId = req.user!.barberId;
  if (!barberId) {
    res.status(400).json({ error: "No barber profile" });
    return;
  }
  try {
    await settleAttendanceFines();
    const today = kigaliParts().date;
    const month = today.slice(0, 7);
    const [face, row, fines, history] = await Promise.all([
      query<{ barber_id: number }>(`SELECT barber_id FROM barber_face_profiles WHERE barber_id = $1`, [barberId]),
      query<{
        clock_in_at: string | null;
        clock_out_at: string | null;
        late: boolean;
      }>(`SELECT clock_in_at, clock_out_at, late FROM barber_attendance WHERE barber_id = $1 AND work_date = $2`, [
        barberId,
        today,
      ]),
      query<{ total: string }>(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM barber_attendance_fines
         WHERE barber_id = $1 AND waived = FALSE AND TO_CHAR(work_date, 'YYYY-MM') = $2`,
        [barberId, month]
      ),
      query<{
        work_date: string;
        clock_in_at: string | null;
        clock_out_at: string | null;
        late: boolean;
        excuse: string | null;
        fine: string | null;
      }>(
        `SELECT d.work_date, a.clock_in_at, a.clock_out_at, COALESCE(a.late, FALSE) AS late,
                e.kind AS excuse,
                CASE WHEN f.fine_id IS NOT NULL AND f.waived = FALSE THEN f.amount ELSE NULL END AS fine
         FROM (
           SELECT work_date FROM barber_attendance WHERE barber_id = $1
           UNION
           SELECT work_date FROM barber_attendance_fines WHERE barber_id = $1
           UNION
           SELECT work_date FROM barber_attendance_excuses WHERE barber_id = $1
         ) d
         LEFT JOIN barber_attendance a ON a.barber_id = $1 AND a.work_date = d.work_date
         LEFT JOIN barber_attendance_excuses e ON e.barber_id = $1 AND e.work_date = d.work_date
         LEFT JOIN barber_attendance_fines f ON f.barber_id = $1 AND f.work_date = d.work_date
         ORDER BY d.work_date DESC
         LIMIT 31`,
        [barberId]
      ),
    ]);
    res.json({
      enrolled: face.length > 0,
      today,
      arrivalBy: "09:00",
      shop: { lat: SHOP_LAT, lng: SHOP_LNG, radiusM: SHOP_RADIUS_M },
      clockInAt: row[0]?.clock_in_at || null,
      clockOutAt: row[0]?.clock_out_at || null,
      late: row[0]?.late ?? null,
      monthFines: num(fines[0]?.total),
      history: history.map((item) => ({
        date: isoDate(item.work_date),
        clockInAt: item.clock_in_at,
        clockOutAt: item.clock_out_at,
        late: item.late,
        excuse: item.excuse,
        fine: item.fine ? num(item.fine) : 0,
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not load attendance" });
  }
});

attendanceRoutes.post("/attendance/enroll", requireAuth, allow("barber"), async (req, res) => {
  const barberId = req.user!.barberId;
  const descriptor = readDescriptor(req.body?.descriptor);
  if (!barberId || !descriptor) {
    res.status(400).json({ error: "Face scan is required" });
    return;
  }
  try {
    await query(
      `INSERT INTO barber_face_profiles (barber_id, descriptor, enrolled_at)
       VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
       ON CONFLICT (barber_id) DO UPDATE
         SET descriptor = EXCLUDED.descriptor, enrolled_at = CURRENT_TIMESTAMP`,
      [barberId, JSON.stringify(descriptor)]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not save face" });
  }
});

attendanceRoutes.post("/attendance/clock", requireAuth, allow("barber"), async (req, res) => {
  const barberId = req.user!.barberId;
  const descriptor = readDescriptor(req.body?.descriptor);
  const place = readPlace(req.body?.lat, req.body?.lng, req.body?.accuracy);
  const action = req.body?.action === "out" ? "out" : "in";
  if (!barberId || !descriptor) {
    res.status(400).json({ error: "Face scan is required" });
    return;
  }
  try {
    const face = await query<{ descriptor: number[] | string }>(
      `SELECT descriptor FROM barber_face_profiles WHERE barber_id = $1`,
      [barberId]
    );
    if (!face[0]) {
      res.status(400).json({ error: "Register your face before clocking in" });
      return;
    }
    const enrolled = readDescriptor(face[0].descriptor);
    if (!enrolled) {
      res.status(400).json({ error: "Face profile is missing. Register again." });
      return;
    }
    const distance = faceDistance(enrolled, descriptor);
    if (distance > FACE_MATCH_MAX) {
      res.status(403).json({ error: "This is not the registered face." });
      return;
    }
    if ("error" in place) {
      res.status(400).json({ error: place.error });
      return;
    }
    const now = kigaliParts();
    const late = now.hour > ARRIVAL_HOUR || (now.hour === ARRIVAL_HOUR && (now.minute > 0 || now.second > 0));
    const existing = await query<{ clock_in_at: string | null; clock_out_at: string | null }>(
      `SELECT clock_in_at, clock_out_at FROM barber_attendance WHERE barber_id = $1 AND work_date = $2`,
      [barberId, now.date]
    );
    if (action === "in") {
      if (existing[0]?.clock_in_at) {
        res.status(400).json({ error: "You already clocked in today" });
        return;
      }
      await query(
        `INSERT INTO barber_attendance (
           barber_id, work_date, clock_in_at, clock_in_lat, clock_in_lng, clock_in_distance_m, face_distance, late
         ) VALUES ($1, $2, NOW(), $3, $4, $5, $6, $7)`,
        [barberId, now.date, place.latitude, place.longitude, place.distance, distance, late]
      );
    } else {
      if (!existing[0]?.clock_in_at) {
        res.status(400).json({ error: "Clock in before clocking out" });
        return;
      }
      if (existing[0].clock_out_at) {
        res.status(400).json({ error: "You already clocked out today" });
        return;
      }
      await query(
        `UPDATE barber_attendance SET clock_out_at = NOW() WHERE barber_id = $1 AND work_date = $2`,
        [barberId, now.date]
      );
    }
    await settleAttendanceFines();
    res.json({ ok: true, late: action === "in" ? late : undefined, faceDistance: distance });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not clock" });
  }
});

attendanceRoutes.get("/attendance/day", requireAuth, allow("manager", "admin"), async (req, res) => {
  const day = String(req.query.date || kigaliParts().date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    res.status(400).json({ error: "Select a date" });
    return;
  }
  try {
    await settleAttendanceFines();
    const rows = await query<{
      barber_id: number;
      barber_code: string;
      full_name: string | null;
      clock_in_at: string | null;
      clock_out_at: string | null;
      late: boolean | null;
      excuse: string | null;
      note: string | null;
      fine: string | null;
      enrolled: boolean;
    }>(
      `SELECT b.barber_id, b.barber_code, u.full_name,
              a.clock_in_at, a.clock_out_at, a.late,
              e.kind AS excuse, e.note,
              CASE WHEN f.fine_id IS NOT NULL AND f.waived = FALSE THEN f.amount ELSE NULL END AS fine,
              (fp.barber_id IS NOT NULL) AS enrolled
       FROM barbers b
       LEFT JOIN users u ON u.user_id = b.user_id
       LEFT JOIN barber_attendance a ON a.barber_id = b.barber_id AND a.work_date = $1
       LEFT JOIN barber_attendance_excuses e ON e.barber_id = b.barber_id AND e.work_date = $1
       LEFT JOIN barber_attendance_fines f ON f.barber_id = b.barber_id AND f.work_date = $1
       LEFT JOIN barber_face_profiles fp ON fp.barber_id = b.barber_id
       WHERE b.is_active = TRUE
       ORDER BY b.barber_code`,
      [day]
    );
    res.json({
      date: day,
      arrivalBy: "09:00",
      rows: rows.map((row) => ({
        barberId: Number(row.barber_id),
        code: row.barber_code,
        name: row.full_name || row.barber_code,
        enrolled: row.enrolled,
        clockInAt: row.clock_in_at,
        clockOutAt: row.clock_out_at,
        late: row.late,
        excuse: row.excuse,
        note: row.note,
        fine: row.fine ? num(row.fine) : 0,
      })),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not load attendance" });
  }
});

attendanceRoutes.post("/attendance/excuse", requireAuth, allow("manager", "admin"), async (req, res) => {
  const parsed = z
    .object({
      barberId: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      kind: z.enum(["reason", "off"]),
      note: z.string().max(240).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Barber, date, and reason or day off are required" });
    return;
  }
  try {
    await query(
      `INSERT INTO barber_attendance_excuses (barber_id, work_date, kind, note, confirmed_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (barber_id, work_date) DO UPDATE
         SET kind = EXCLUDED.kind, note = EXCLUDED.note, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = CURRENT_TIMESTAMP`,
      [parsed.data.barberId, parsed.data.date, parsed.data.kind, parsed.data.note || null, req.user!.userId]
    );
    await query(
      `UPDATE barber_attendance_fines SET waived = TRUE WHERE barber_id = $1 AND work_date = $2`,
      [parsed.data.barberId, parsed.data.date]
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not save confirmation" });
  }
});

attendanceRoutes.delete("/attendance/excuse", requireAuth, allow("manager", "admin"), async (req, res) => {
  const barberId = Number(req.query.barberId);
  const day = String(req.query.date || "");
  if (!barberId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    res.status(400).json({ error: "Barber and date are required" });
    return;
  }
  try {
    await query(`DELETE FROM barber_attendance_excuses WHERE barber_id = $1 AND work_date = $2`, [barberId, day]);
    await settleAttendanceFines();
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Could not clear confirmation" });
  }
});
