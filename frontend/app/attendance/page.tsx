"use client";

import { useEffect, useRef, useState } from "react";
import { ActionModal } from "@/components/ActionModal";
import { BusyButton } from "@/components/BusyButton";
import { Kpi, Panel, Shell, useSession } from "@/components/Shell";
import { api, money } from "@/lib/api";
import { readShopLocation, startFaceScan, warmShopLocation, type FaceScanUpdate } from "@/lib/faceScan";
import { kigaliCalendarDate } from "@/lib/time";

type Mine = {
  enrolled: boolean;
  today: string;
  arrivalBy: string;
  clockInAt: string | null;
  clockOutAt: string | null;
  late: boolean | null;
  monthFines: number;
  history: Array<{
    date: string;
    clockInAt: string | null;
    clockOutAt: string | null;
    late: boolean;
    excuse: string | null;
    fine: number;
  }>;
};

type DayRow = {
  barberId: number;
  code: string;
  name: string;
  enrolled: boolean;
  clockInAt: string | null;
  clockOutAt: string | null;
  late: boolean | null;
  excuse: string | null;
  note: string | null;
  fine: number;
};

function clockLabel(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString("en-GB", { timeZone: "Africa/Kigali", hour: "2-digit", minute: "2-digit" });
}

export default function AttendancePage() {
  const user = useSession();
  if (user?.role === "barber") return <BarberAttendance />;
  if (user?.role === "manager" || user?.role === "admin") return <ManagerAttendance />;
  return (
    <Shell title="Attendance">
      <p>Attendance is for barbers and the manager.</p>
    </Shell>
  );
}

function BarberAttendance() {
  const user = useSession();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scanRef = useRef<ReturnType<typeof startFaceScan> | null>(null);
  const holdScanUi = useRef(false);
  const autoStarted = useRef(false);
  const [data, setData] = useState<Mine | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [scanReady, setScanReady] = useState(false);
  const [scanMode, setScanMode] = useState<"enroll" | "in" | "out" | null>(null);
  const [scan, setScan] = useState<FaceScanUpdate>({
    message: "Open the camera to start the face scan.",
    faceFound: false,
    progress: 0,
  });

  async function load() {
    setData(await api<Mine>("/api/attendance/me"));
  }

  useEffect(() => {
    if (!user) return;
    load().catch((err) => setError(err instanceof Error ? err.message : "Could not load"));
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    if (!cameraOn) return;
    setScanReady(false);
    if (scanMode === "in" || scanMode === "out") warmShopLocation().catch(() => undefined);
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
      .then(async (next) => {
        if (cancelled) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = next;
        if (!videoRef.current) return;
        videoRef.current.srcObject = next;
        await videoRef.current.play();
        if (!cancelled && videoRef.current && canvasRef.current) {
          scanRef.current = startFaceScan(videoRef.current, canvasRef.current, (update) => {
            if (!holdScanUi.current) setScan(update);
          });
          setScanReady(true);
        }
      })
      .catch(() => setError("Allow the camera so you can scan your face."));
    return () => {
      cancelled = true;
      setScanReady(false);
      scanRef.current?.stop();
      scanRef.current = null;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [cameraOn, scanMode]);

  async function scanAndSend(path: string, extra: Record<string, unknown> = {}, atShop = false) {
    setBusy(true);
    setError("");
    holdScanUi.current = false;
    try {
      if (!scanRef.current) throw new Error("Open the camera first.");
      const descriptor = await scanRef.current.scan();
      holdScanUi.current = true;
      const place = atShop
        ? await (async () => {
            setScan({
              message: "Scan complete. Checking the registered face and the shop…",
              faceFound: true,
              progress: 1,
            });
            return readShopLocation();
          })()
        : null;
      setScan({ message: atShop ? "Saving the clock…" : "Saving the registered face…", faceFound: true, progress: 1 });
      await api(path, {
        method: "POST",
        body: JSON.stringify({
          descriptor,
          ...(place ? { lat: place.lat, lng: place.lng, accuracy: place.accuracy } : {}),
          ...extra,
        }),
      });
      await load();
      setScan({
        message: path.includes("enroll") ? "Face registered." : extra.action === "out" ? "Clocked out." : "Clocked in.",
        faceFound: true,
        progress: 1,
      });
      window.setTimeout(() => {
        setScanMode(null);
        setCameraOn(false);
      }, 900);
    } catch (err) {
      holdScanUi.current = true;
      const message = err instanceof Error ? err.message : "Could not scan";
      setError(message);
      setScan({ message, faceFound: true, progress: 1 });
    } finally {
      setBusy(false);
      window.setTimeout(() => {
        holdScanUi.current = false;
      }, 1600);
    }
  }

  function openScan(mode: "enroll" | "in" | "out") {
    autoStarted.current = false;
    setError("");
    setScan({ message: "Opening the camera…", faceFound: false, progress: 0 });
    setScanMode(mode);
    setCameraOn(true);
  }

  function closeScan() {
    if (busy) return;
    autoStarted.current = false;
    setScanMode(null);
    setCameraOn(false);
  }

  useEffect(() => {
    if (!scanMode || !scanReady || busy || autoStarted.current) return;
    autoStarted.current = true;
    const path = scanMode === "enroll" ? "/api/attendance/enroll" : "/api/attendance/clock";
    const extra = scanMode === "enroll" ? {} : { action: scanMode };
    void scanAndSend(path, extra, scanMode !== "enroll");
    // scanAndSend is recreated each render; the ref guard keeps this to one start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanMode, scanReady, busy]);

  return (
    <Shell title="Attendance">
      {error && !scanMode ? <div className="alert alert-danger">{error}</div> : null}
      <div className="daily-summary" style={{ marginBottom: "1rem" }}>
        <Kpi label="Arrive by" value={data?.arrivalBy || "09:00"} />
        <Kpi label="This month fines" value={money(data?.monthFines ?? 0)} />
        <Kpi label="Today in" value={clockLabel(data?.clockInAt ?? null)} />
        <Kpi label="Today out" value={clockLabel(data?.clockOutAt ?? null)} />
      </div>
      <Panel title={data?.enrolled ? "Clock with your face" : "Register your face"}>
        <p style={{ marginTop: 0 }}>
          {data?.enrolled
            ? "Clock in opens a scan. It must match the registered face, and you must be at the shop. Arrival after 09:00 is recorded as late. The 1,000 fine is not active yet."
            : "Register your live face once. You can do this anywhere. The shop check happens later, when you clock in."}
        </p>
        <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
          {!data?.enrolled ? (
            <BusyButton variant="primary" onClick={() => openScan("enroll")}>
              Register my face
            </BusyButton>
          ) : (
            <>
              <BusyButton variant="primary" disabled={Boolean(data.clockInAt)} onClick={() => openScan("in")}>
                Scan to clock in
              </BusyButton>
              <BusyButton
                variant="action"
                disabled={!data.clockInAt || Boolean(data.clockOutAt)}
                onClick={() => openScan("out")}
              >
                Scan to clock out
              </BusyButton>
            </>
          )}
        </div>
        {data?.late ? <p>Today you clocked in after 09:00.</p> : null}
      </Panel>
      {scanMode ? (
        <ActionModal
          title={scanMode === "enroll" ? "Register your face" : scanMode === "out" ? "Scan to clock out" : "Scan to clock in"}
          onClose={closeScan}
          busy={busy}
        >
          {error ? <div className="alert alert-danger">{error}</div> : null}
          <p style={{ marginTop: 0 }}>
            {scanMode === "enroll"
              ? "Look at the camera and blink once. This saves your face. You do not need to be at the shop."
              : "Look at the camera and blink once. The scan checks the registered face and that you are at the shop."}
          </p>
          <div className="face-scan face-scan-modal">
            <video ref={videoRef} playsInline muted autoPlay />
            <canvas ref={canvasRef} />
          </div>
          <div className="face-scan-status">
            <p>{scan.message}</p>
            <div className="face-scan-bar" aria-hidden="true">
              <span style={{ width: `${Math.round(scan.progress * 100)}%` }} />
            </div>
          </div>
          {!busy && error ? (
            <div className="action-modal-footer">
              <BusyButton
                variant="primary"
                onClick={() => {
                  setError("");
                  const path = scanMode === "enroll" ? "/api/attendance/enroll" : "/api/attendance/clock";
                  const extra = scanMode === "enroll" ? {} : { action: scanMode };
                  void scanAndSend(path, extra, scanMode !== "enroll");
                }}
              >
                Scan again
              </BusyButton>
            </div>
          ) : null}
        </ActionModal>
      ) : null}
      <Panel title="Recent days">
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>In</th>
              <th>Out</th>
              <th>Status</th>
              <th>Fine</th>
            </tr>
          </thead>
          <tbody>
            {!data || data.history.length === 0 ? (
              <tr>
                <td colSpan={5}>No clock records yet.</td>
              </tr>
            ) : (
              data.history.map((row) => (
                <tr key={row.date}>
                  <td>{row.date}</td>
                  <td>{clockLabel(row.clockInAt)}</td>
                  <td>{clockLabel(row.clockOutAt)}</td>
                  <td>
                    {row.excuse ? row.excuse : row.fine ? "Missed or late" : row.late ? "Late" : row.clockInAt ? "On time" : "—"}
                  </td>
                  <td>{row.fine ? money(row.fine) : "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Panel>
    </Shell>
  );
}

function ManagerAttendance() {
  const user = useSession();
  const [date, setDate] = useState(kigaliCalendarDate());
  const [rows, setRows] = useState<DayRow[]>([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);

  async function load(nextDate = date) {
    const data = await api<{ rows: DayRow[] }>(`/api/attendance/day?date=${nextDate}`);
    setRows(data.rows);
  }

  useEffect(() => {
    if (!user) return;
    load(date).catch((err) => setError(err instanceof Error ? err.message : "Could not load"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, date]);

  async function confirm(row: DayRow, kind: "reason" | "off") {
    setBusyId(row.barberId);
    setError("");
    try {
      await api("/api/attendance/excuse", {
        method: "POST",
        body: JSON.stringify({ barberId: row.barberId, date, kind }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not confirm");
    } finally {
      setBusyId(null);
    }
  }

  async function clear(row: DayRow) {
    setBusyId(row.barberId);
    setError("");
    try {
      await api(`/api/attendance/excuse?barberId=${row.barberId}&date=${date}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Shell title="Attendance">
      {error ? <div className="alert alert-danger">{error}</div> : null}
      <Panel
        title="Barber attendance"
        actions={
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} style={{ minHeight: 40 }} />
        }
      >
        <p style={{ marginTop: 0 }}>
          A barber first registers a face from anywhere. Clock-in then checks that the live face matches and that they are
          at the shop, by 09:00. You can confirm a reason or a day off. The 1,000 fine is not active yet.
        </p>
        <table className="data-table">
          <thead>
            <tr>
              <th>Barber</th>
              <th>In</th>
              <th>Out</th>
              <th>Status</th>
              <th>Fine</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.barberId}>
                <td>
                  {row.name} ({row.code})
                  {!row.enrolled ? " · face not enrolled" : ""}
                </td>
                <td>{clockLabel(row.clockInAt)}</td>
                <td>{clockLabel(row.clockOutAt)}</td>
                <td>
                  {row.excuse === "off"
                    ? "Day off"
                    : row.excuse === "reason"
                      ? "Reason confirmed"
                      : row.clockInAt
                        ? row.late
                          ? "Late"
                          : "On time"
                        : "Not clocked in"}
                </td>
                <td>{row.fine ? money(row.fine) : "—"}</td>
                <td>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                    <BusyButton variant="action" busy={busyId === row.barberId} onClick={() => confirm(row, "reason")}>
                      Reason
                    </BusyButton>
                    <BusyButton variant="primary" busy={busyId === row.barberId} onClick={() => confirm(row, "off")}>
                      Day off
                    </BusyButton>
                    {row.excuse ? (
                      <BusyButton variant="danger" busy={busyId === row.barberId} onClick={() => clear(row)}>
                        Clear
                      </BusyButton>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </Shell>
  );
}
