/** Live face scan from the camera. A still photo is not enough: the scan waits for a blink, then reads several frames. */

export type FaceScanUpdate = {
  message: string;
  faceFound: boolean;
  progress: number;
};

type Point = { x: number; y: number };

type FaceScanSession = {
  scan: () => Promise<number[]>;
  stop: () => void;
};

let modelsReady: Promise<typeof import("face-api.js")> | null = null;

async function loadFaceApi() {
  if (!modelsReady) {
    modelsReady = (async () => {
      const faceapi = await import("face-api.js");
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
        faceapi.nets.faceLandmark68Net.loadFromUri("/models"),
        faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
      ]);
      return faceapi;
    })();
  }
  return modelsReady;
}

function dist(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function eyeAspect(eye: Point[]) {
  if (eye.length < 6) return 1;
  return (dist(eye[1], eye[5]) + dist(eye[2], eye[4])) / (2 * Math.max(dist(eye[0], eye[3]), 1));
}

function averageDescriptor(samples: number[][]) {
  const out = new Array(128).fill(0);
  for (const sample of samples) {
    for (let i = 0; i < 128; i += 1) out[i] += sample[i];
  }
  for (let i = 0; i < 128; i += 1) out[i] /= samples.length;
  return out;
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForVideo(video: HTMLVideoElement) {
  const started = Date.now();
  while (video.readyState < 2 || video.videoWidth < 16) {
    if (Date.now() - started > 8000) throw new Error("Camera is not ready. Open it again.");
    await wait(80);
  }
}

function drawScan(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  face: { box: { x: number; y: number; width: number; height: number }; landmarks: Point[] } | null,
  scanning: boolean
) {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx || width < 16) return;

  const cx = width / 2;
  const cy = height * 0.46;
  const rx = width * 0.32;
  const ry = height * 0.38;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = Math.max(3, width * 0.008);
  ctx.strokeStyle = face ? "#ffffff" : "rgba(255, 255, 255, 0.55)";
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  const travel = (Date.now() % 1500) / 1500;
  const lineY = cy - ry + travel * ry * 2;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = scanning ? "rgba(255, 255, 255, 0.95)" : "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = Math.max(2, width * 0.006);
  ctx.beginPath();
  ctx.moveTo(cx - rx, lineY);
  ctx.lineTo(cx + rx, lineY);
  ctx.stroke();
  ctx.restore();

  if (!face) return;
  ctx.fillStyle = "#ffffff";
  for (const point of face.landmarks) {
    ctx.beginPath();
    ctx.arc(point.x, point.y, Math.max(1.4, width * 0.004), 0, Math.PI * 2);
    ctx.fill();
  }
}

export function startFaceScan(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  onUpdate: (update: FaceScanUpdate) => void
): FaceScanSession {
  let stopped = false;
  let scanning = false;
  let scanToken = 0;
  let failed: string | null = null;
  const pending: {
    current: { resolve: (value: number[]) => void; reject: (error: Error) => void } | null;
  } = { current: null };

  const failScan = (message: string) => {
    if (!pending.current) return;
    const current = pending.current;
    pending.current = null;
    scanning = false;
    current.reject(new Error(message));
  };

  const loop = (async () => {
    onUpdate({ message: "Loading the face scan…", faceFound: false, progress: 0 });
    const faceapi = await loadFaceApi();
    await waitForVideo(video);
    const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 });

    let blinkClosed = false;
    let blinked = false;
    let samples: number[][] = [];
    let scanStarted = 0;
    let seenToken = 0;

    while (!stopped) {
      if (scanning && seenToken !== scanToken) {
        seenToken = scanToken;
        blinkClosed = false;
        blinked = false;
        samples = [];
        scanStarted = Date.now();
      }
      const detections = await faceapi.detectAllFaces(video, options).withFaceLandmarks().withFaceDescriptors();
      const only = detections.length === 1 ? detections[0] : null;
      const landmarks = only
        ? only.landmarks.positions.map((point) => ({ x: point.x, y: point.y }))
        : [];
      drawScan(
        canvas,
        video,
        only ? { box: only.detection.box, landmarks } : null,
        scanning
      );

      if (!scanning) {
        if (detections.length > 1) {
          onUpdate({ message: "Only one face should be in the camera.", faceFound: false, progress: 0 });
        } else if (!only) {
          onUpdate({ message: "Place your face in the oval.", faceFound: false, progress: 0 });
        } else {
          onUpdate({ message: "Face found. Start the scan, then blink once.", faceFound: true, progress: 0 });
        }
        await wait(70);
        continue;
      }

      if (Date.now() - scanStarted > 30000) {
        failScan("The scan timed out. Look at the camera and blink once.");
        await wait(70);
        continue;
      }

      if (detections.length > 1) {
        blinkClosed = false;
        blinked = false;
        samples = [];
        onUpdate({ message: "Only one face should be in the camera.", faceFound: false, progress: 0.1 });
        await wait(70);
        continue;
      }
      if (!only) {
        blinkClosed = false;
        blinked = false;
        samples = [];
        onUpdate({ message: "Keep your face in the oval.", faceFound: false, progress: 0.1 });
        await wait(70);
        continue;
      }

      const box = only.detection.box;
      if (box.width < video.videoWidth * 0.22) {
        onUpdate({ message: "Move closer to the camera.", faceFound: true, progress: 0.15 });
        await wait(70);
        continue;
      }

      const ear = (eyeAspect(only.landmarks.getLeftEye()) + eyeAspect(only.landmarks.getRightEye())) / 2;
      if (!blinked) {
        if (ear < 0.21) blinkClosed = true;
        if (blinkClosed && ear > 0.25) blinked = true;
        onUpdate({
          message: blinkClosed ? "Open your eyes." : "Blink once so the scan knows this is a live face.",
          faceFound: true,
          progress: blinkClosed ? 0.4 : 0.25,
        });
        await wait(70);
        continue;
      }

      samples.push(Array.from(only.descriptor));
      onUpdate({
        message: "Hold still. Scanning your face…",
        faceFound: true,
        progress: 0.45 + (samples.length / 6) * 0.55,
      });
      const current = pending.current;
      if (samples.length >= 6 && current) {
        pending.current = null;
        scanning = false;
        current.resolve(averageDescriptor(samples));
      }
      await wait(90);
    }
  })().catch((error) => {
    const message = error instanceof Error ? error.message : "Face scan could not start.";
    failed = message;
    onUpdate({ message, faceFound: false, progress: 0 });
    failScan(message);
  });

  return {
    scan() {
      if (stopped) return Promise.reject(new Error("Open the camera first."));
      if (failed) return Promise.reject(new Error(failed));
      if (pending.current) return Promise.reject(new Error("A scan is already running."));
      scanning = true;
      scanToken += 1;
      return new Promise<number[]>((resolve, reject) => {
        pending.current = { resolve, reject };
      }).finally(() => {
        scanning = false;
      });
    },
    stop() {
      stopped = true;
      failScan("The scan was stopped.");
      void loop;
    },
  };
}

export function readShopLocation(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This phone cannot share location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
        }),
      () => reject(new Error("Allow location so the shop can see you are at Barbazza.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}
