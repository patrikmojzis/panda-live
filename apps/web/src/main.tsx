import {
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Mic,
  Moon,
  PackageCheck,
  Play,
  PlugZap,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {useEffect, useRef, useState, type CSSProperties} from "react";
import {createRoot} from "react-dom/client";
import type {GatewayDelivery, GatewaySettingsInput} from "@panda-live/shared";
import {authClient} from "./auth-client";
import {
  clearGatewaySettings,
  createLiveSession,
  getGatewaySettings,
  liveStreamUrl,
  saveGatewaySettings,
  stopLiveSession,
  testGatewaySettings,
} from "./api";
import "./styles.css";

type LiveState = "idle" | "starting" | "live" | "stopping";

const SILENCE_PAUSE_MS = 60_000;
const VOICE_WAKE_LEVEL = 0.35;
const AUDIO_TARGET_SAMPLE_RATE = 16_000;
const AUDIO_PROCESS_BUFFER_SIZE = 2048;
const AUDIO_PRE_ROLL_MS = 2_000;
const AUDIO_SOCKET_MAX_BUFFERED_BYTES = 1024 * 1024;
const RMS_NOISE_FLOOR_INITIAL = 0.003;
const RMS_WAKE_FLOOR = 0.005;
const RMS_SLEEP_FLOOR = 0.0035;
const RMS_WAKE_MULTIPLIER = 1.4;
const RMS_SLEEP_MULTIPLIER = 1.2;
const companionArtSrc = "/assets/login-alternatives/live-element-b.png";

type AudioRuntime = {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
};

function LoginPanel() {
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState<"email" | "otp">("email");
  const [message, setMessage] = useState("");

  async function sendOtp() {
    setMessage("");
    const result = await authClient.emailOtp.sendVerificationOtp({
      email,
      type: "sign-in",
    });
    if (result.error) {
      setMessage(result.error.message ?? "Could not send code.");
      return;
    }
    setStep("otp");
  }

  async function verifyOtp() {
    setMessage("");
    const result = await authClient.signIn.emailOtp({
      email,
      otp,
      name: email.split("@")[0] || "Panda Live user",
    });
    if (result.error) {
      setMessage(result.error.message ?? "That code did not land.");
    }
  }

  async function signInWithPasskey() {
    setMessage("");
    const result = await authClient.signIn.passkey({autoFill: false});
    if (result?.error) {
      setMessage(result.error.message ?? "Passkey sign-in failed.");
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <img className="companion-art" src={companionArtSrc} alt="" />
        <h1>Panda Live</h1>
        <p className="muted">Invite-only ambient context for the moments worth remembering.</p>

        <div className="auth-actions">
          {step === "email" ? (
            <>
              <input
                autoComplete="email webauthn"
                inputMode="email"
                placeholder="you@salespanda.app"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <button className="primary" onClick={sendOtp} disabled={!email}>
                <Play size={18} />
                Send code
              </button>
            </>
          ) : (
            <>
              <input
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="6-digit code"
                value={otp}
                onChange={(event) => setOtp(event.target.value)}
              />
              <button className="primary" onClick={verifyOtp} disabled={otp.length < 6}>
                <ShieldCheck size={18} />
                Verify
              </button>
            </>
          )}
          <button className="ghost" onClick={signInWithPasskey}>
            <ShieldCheck size={18} />
            Use passkey
          </button>
        </div>

        {message ? <p className="notice">{message}</p> : null}
      </section>
    </main>
  );
}

function PasskeyGate() {
  const [message, setMessage] = useState("");

  async function addPasskey() {
    setMessage("");
    const result = await authClient.passkey.addPasskey({
      name: "Panda Live",
      authenticatorAttachment: "platform",
    });
    if (result?.error) {
      setMessage(result.error.message ?? "Could not add passkey.");
      return;
    }
    window.location.reload();
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <img className="companion-art compact" src={companionArtSrc} alt="" />
        <h1>Secure this account</h1>
        <p className="muted">Add a passkey before Live can listen. Annoying? A little. Correct? Absolutely.</p>
        <button className="primary" onClick={addPasskey}>
          <ShieldCheck size={18} />
          Add passkey
        </button>
        {message ? <p className="notice">{message}</p> : null}
      </section>
    </main>
  );
}

type GatewaySettingsForm = {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
  eventType: string;
  delivery: GatewayDelivery;
  textMaxBytes: string;
};

const defaultGatewaySettingsForm: GatewaySettingsForm = {
  gatewayUrl: "",
  clientId: "",
  clientSecret: "",
  eventType: "meeting.transcript",
  delivery: "wake",
  textMaxBytes: "65536",
};

function GatewaySettingsPanel({onBack}: {onBack: () => void}) {
  const [form, setForm] = useState<GatewaySettingsForm>(defaultGatewaySettingsForm);
  const [configured, setConfigured] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"loading" | "saving" | "testing" | "clearing" | null>("loading");

  useEffect(() => {
    let cancelled = false;
    setBusy("loading");
    void getGatewaySettings()
      .then(({settings}) => {
        if (cancelled) {
          return;
        }
        setConfigured(settings.configured);
        setForm({
          gatewayUrl: settings.gatewayUrl ?? "",
          clientId: settings.clientId ?? "",
          clientSecret: "",
          eventType: settings.eventType ?? defaultGatewaySettingsForm.eventType,
          delivery: settings.delivery ?? defaultGatewaySettingsForm.delivery,
          textMaxBytes: String(settings.textMaxBytes ?? defaultGatewaySettingsForm.textMaxBytes),
        });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : "Could not load Gateway settings.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  function updateForm<Key extends keyof GatewaySettingsForm>(key: Key, value: GatewaySettingsForm[Key]) {
    setForm((current) => ({...current, [key]: value}));
  }

  function buildPayload(): GatewaySettingsInput {
    const payload: GatewaySettingsInput = {
      gatewayUrl: form.gatewayUrl.trim(),
      clientId: form.clientId.trim(),
      eventType: form.eventType.trim(),
      delivery: form.delivery,
      textMaxBytes: Number(form.textMaxBytes),
    };
    if (form.clientSecret.trim()) {
      payload.clientSecret = form.clientSecret.trim();
    }
    return payload;
  }

  async function saveSettings() {
    setMessage("");
    setBusy("saving");
    try {
      const {settings} = await saveGatewaySettings(buildPayload());
      setConfigured(settings.configured);
      setForm((current) => ({...current, clientSecret: ""}));
      setMessage("Saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save Gateway settings.");
    } finally {
      setBusy(null);
    }
  }

  async function testSettings() {
    setMessage("");
    setBusy("testing");
    try {
      const result = await testGatewaySettings();
      setMessage(result.message);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Gateway test failed.");
    } finally {
      setBusy(null);
    }
  }

  async function clearSettings() {
    setMessage("");
    setBusy("clearing");
    try {
      await clearGatewaySettings();
      setConfigured(false);
      setForm(defaultGatewaySettingsForm);
      setMessage("Cleared.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not clear Gateway settings.");
    } finally {
      setBusy(null);
    }
  }

  const isBusy = busy !== null;
  const canSave =
    !isBusy &&
    Boolean(form.gatewayUrl.trim()) &&
    Boolean(form.clientId.trim()) &&
    Boolean(form.eventType.trim()) &&
    Boolean(form.textMaxBytes) &&
    (configured || Boolean(form.clientSecret.trim()));

  return (
    <section className="settings-stage">
      <div className="settings-panel">
        <div className="settings-heading">
          <button className="ghost icon-button" type="button" onClick={onBack} aria-label="Back">
            <ArrowLeft size={20} />
          </button>
          <div>
            <p className="eyebrow">Gateway</p>
            <h1>Connection</h1>
          </div>
          <span className={`status-pill ${configured ? "is-ready" : ""}`}>
            <CheckCircle2 size={16} />
            {configured ? "configured" : "missing"}
          </span>
        </div>

        <div className="settings-grid">
          <label>
            <span>Gateway URL</span>
            <input
              placeholder="http://localhost:8094"
              value={form.gatewayUrl}
              onChange={(event) => updateForm("gatewayUrl", event.target.value)}
            />
          </label>
          <label>
            <span>Client ID</span>
            <input
              autoComplete="off"
              placeholder="pgc_..."
              value={form.clientId}
              onChange={(event) => updateForm("clientId", event.target.value)}
            />
          </label>
          <label>
            <span>Client secret</span>
            <input
              autoComplete="new-password"
              placeholder={configured ? "leave blank to keep current" : "pgs_..."}
              type="password"
              value={form.clientSecret}
              onChange={(event) => updateForm("clientSecret", event.target.value)}
            />
          </label>
          <label>
            <span>Event type</span>
            <input
              placeholder="meeting.transcript"
              value={form.eventType}
              onChange={(event) => updateForm("eventType", event.target.value)}
            />
          </label>
          <label>
            <span>Delivery</span>
            <select
              value={form.delivery}
              onChange={(event) => updateForm("delivery", event.target.value as GatewayDelivery)}
            >
              <option value="wake">wake</option>
              <option value="queue">queue</option>
            </select>
          </label>
          <label>
            <span>Max bytes</span>
            <input
              inputMode="numeric"
              min={1024}
              max={65536}
              type="number"
              value={form.textMaxBytes}
              onChange={(event) => updateForm("textMaxBytes", event.target.value)}
            />
          </label>
        </div>

        <div className="settings-actions">
          <button className="primary" type="button" onClick={saveSettings} disabled={!canSave}>
            <Save size={18} />
            {busy === "saving" ? "Saving" : "Save"}
          </button>
          <button className="ghost" type="button" onClick={testSettings} disabled={isBusy || !configured}>
            <PlugZap size={18} />
            {busy === "testing" ? "Testing" : "Test"}
          </button>
          <button className="ghost danger-ghost" type="button" onClick={clearSettings} disabled={isBusy || !configured}>
            <Trash2 size={18} />
            Clear
          </button>
        </div>

        {message ? <p className="notice">{message}</p> : null}
      </div>
    </section>
  );
}

function LiveApp() {
  const [liveState, setLiveState] = useState<LiveState>("idle");
  const [activeView, setActiveView] = useState<"live" | "settings">("live");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [isResting, setIsResting] = useState(false);
  const [contextSendCount, setContextSendCount] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [quietNappedMs, setQuietNappedMs] = useState(0);
  const [now, setNow] = useState(Date.now());
  const audioRuntimeRef = useRef<AudioRuntime | null>(null);
  const streamSocketRef = useRef<WebSocket | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const isRestingRef = useRef(false);
  const isStoppingRef = useRef(false);
  const quietNapStartedAtRef = useRef<number | null>(null);
  const quietNappedMsRef = useRef(0);
  const lastVoiceAtRef = useRef<number>(Date.now());
  const preRollFramesRef = useRef<Float32Array[]>([]);
  const preRollSamplesRef = useRef(0);
  const isAudioGateOpenRef = useRef(false);
  const noiseFloorRef = useRef(RMS_NOISE_FLOOR_INITIAL);

  useEffect(() => {
    if (liveState === "idle") {
      return;
    }

    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [liveState]);

  useEffect(() => {
    return () => {
      isStoppingRef.current = true;
      void stopAudioBouncer();
      void closeLiveStream();
    };
  }, []);

  function setRestingState(value: boolean) {
    if (isRestingRef.current === value) {
      return;
    }

    const timestamp = Date.now();
    if (value) {
      quietNapStartedAtRef.current = timestamp;
    } else if (quietNapStartedAtRef.current !== null) {
      quietNappedMsRef.current += timestamp - quietNapStartedAtRef.current;
      quietNapStartedAtRef.current = null;
      setQuietNappedMs(quietNappedMsRef.current);
    }

    isRestingRef.current = value;
    setIsResting(value);
  }

  function resetQuietNapStats(startResting = false) {
    quietNappedMsRef.current = 0;
    quietNapStartedAtRef.current = startResting ? Date.now() : null;
    setQuietNappedMs(0);
    isRestingRef.current = startResting;
    setIsResting(startResting);
  }

  function sendStreamJson(payload: Record<string, unknown>) {
    const socket = streamSocketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.send(JSON.stringify(payload));
  }

  function encodePcm16(frame: Float32Array): ArrayBuffer {
    const buffer = new ArrayBuffer(frame.length * 2);
    const view = new DataView(buffer);
    for (let index = 0; index < frame.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, frame[index] ?? 0));
      view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return buffer;
  }

  function sendAudioFrame(frame: Float32Array) {
    const socket = streamSocketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (socket.bufferedAmount > AUDIO_SOCKET_MAX_BUFFERED_BYTES) {
      return;
    }
    socket.send(encodePcm16(frame));
  }

  function resetAudioBouncer() {
    preRollFramesRef.current = [];
    preRollSamplesRef.current = 0;
    isAudioGateOpenRef.current = false;
    noiseFloorRef.current = RMS_NOISE_FLOOR_INITIAL;
  }

  function closeAudioGate() {
    if (!isAudioGateOpenRef.current) {
      return;
    }
    sendStreamJson({type: "speech_end"});
    isAudioGateOpenRef.current = false;
    preRollFramesRef.current = [];
    preRollSamplesRef.current = 0;
    setRestingState(true);
  }

  function openAudioGate() {
    if (isAudioGateOpenRef.current) {
      return;
    }
    isAudioGateOpenRef.current = true;
    setRestingState(false);
    sendStreamJson({type: "speech_start"});
    for (const bufferedFrame of preRollFramesRef.current) {
      sendAudioFrame(bufferedFrame);
    }
    preRollFramesRef.current = [];
    preRollSamplesRef.current = 0;
  }

  function frameRms(frame: Float32Array): number {
    let sum = 0;
    for (const sample of frame) {
      sum += sample * sample;
    }
    return Math.sqrt(sum / Math.max(1, frame.length));
  }

  function resampleAudioFrame(frame: Float32Array, sourceSampleRate: number): Float32Array {
    if (Math.round(sourceSampleRate) === AUDIO_TARGET_SAMPLE_RATE) {
      return frame.slice();
    }

    const ratio = sourceSampleRate / AUDIO_TARGET_SAMPLE_RATE;
    const outputLength = Math.max(1, Math.floor(frame.length / ratio));
    const output = new Float32Array(outputLength);
    for (let index = 0; index < outputLength; index += 1) {
      const position = index * ratio;
      const left = Math.floor(position);
      const right = Math.min(frame.length - 1, left + 1);
      const fraction = position - left;
      output[index] = (frame[left] ?? 0) * (1 - fraction) + (frame[right] ?? 0) * fraction;
    }
    return output;
  }

  function rememberPreRoll(frame: Float32Array) {
    preRollFramesRef.current.push(frame);
    preRollSamplesRef.current += frame.length;

    const maxSamples = Math.round((AUDIO_PRE_ROLL_MS / 1000) * AUDIO_TARGET_SAMPLE_RATE);
    while (preRollSamplesRef.current > maxSamples) {
      const removed = preRollFramesRef.current.shift();
      preRollSamplesRef.current -= removed?.length ?? 0;
    }
  }

  function handleAudioFrame(inputFrame: Float32Array, sampleRate: number) {
    if (isStoppingRef.current) {
      return;
    }

    const rms = frameRms(inputFrame);
    const wakeThreshold = Math.max(RMS_WAKE_FLOOR, noiseFloorRef.current * RMS_WAKE_MULTIPLIER);
    const sleepThreshold = Math.max(RMS_SLEEP_FLOOR, noiseFloorRef.current * RMS_SLEEP_MULTIPLIER);
    const hasRoomSound = rms >= wakeThreshold;
    const isBasicallySilent = rms <= sleepThreshold;
    const displayLevel = Math.min(1, rms / Math.max(wakeThreshold, 0.001));
    const audioFrame = resampleAudioFrame(inputFrame, sampleRate);

    setVoiceLevel((previous) => previous * 0.76 + displayLevel * 0.24);

    if (!isAudioGateOpenRef.current && isBasicallySilent) {
      noiseFloorRef.current = noiseFloorRef.current * 0.98 + rms * 0.02;
    }

    if (hasRoomSound) {
      lastVoiceAtRef.current = Date.now();
      if (isRestingRef.current) {
        setRestingState(false);
      }
    } else if (!isRestingRef.current && Date.now() - lastVoiceAtRef.current > SILENCE_PAUSE_MS) {
      closeAudioGate();
    }

    if (!isAudioGateOpenRef.current) {
      rememberPreRoll(audioFrame);
      if (hasRoomSound) {
        openAudioGate();
      }
      return;
    }

    sendAudioFrame(audioFrame);
    if (isBasicallySilent && Date.now() - lastVoiceAtRef.current > SILENCE_PAUSE_MS) {
      closeAudioGate();
    }
  }

  function handleStreamMessage(event: MessageEvent) {
    if (typeof event.data !== "string") {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || !("type" in message)) {
      return;
    }
    if (message.type === "transcript") {
      setContextSendCount((count) => count + 1);
    }
    if (message.type === "error" && "message" in message && typeof message.message === "string") {
      setError(message.message);
    }
  }

  async function openLiveStream(nextSessionId: string): Promise<void> {
    const socket = new WebSocket(liveStreamUrl(nextSessionId));
    streamSocketRef.current = socket;

    await new Promise<void>((resolve, reject) => {
      let ready = false;
      const timeout = window.setTimeout(() => reject(new Error("Live stream did not get ready.")), 10_000);

      socket.onmessage = (event) => {
        if (typeof event.data !== "string") {
          return;
        }
        let message: unknown;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || typeof message !== "object" || !("type" in message)) {
          return;
        }
        if (message.type === "ready") {
          ready = true;
          window.clearTimeout(timeout);
          resolve();
          return;
        }
        handleStreamMessage(event);
      };

      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Live stream connection failed."));
      };

      socket.onclose = (event) => {
        window.clearTimeout(timeout);
        if (!ready) {
          reject(new Error(event.reason || "Live stream closed before it was ready."));
          return;
        }
        if (!isStoppingRef.current) {
          setError(event.reason || "Live stream closed.");
        }
      };
    });

    socket.onmessage = handleStreamMessage;
  }

  async function closeLiveStream() {
    const socket = streamSocketRef.current;
    if (!socket) {
      return;
    }

    closeAudioGate();
    if (socket.readyState === WebSocket.OPEN) {
      sendStreamJson({type: "close"});
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(resolve, 2500);
        const previousClose = socket.onclose;
        socket.onclose = (event) => {
          window.clearTimeout(timeout);
          previousClose?.call(socket, event);
          resolve();
        };
      });
    }

    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close();
    }
    streamSocketRef.current = null;
  }

  async function startAudioBouncer(stream: MediaStream): Promise<void> {
    const AudioContextConstructor =
      window.AudioContext ??
      (window as typeof window & {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioContextConstructor) {
      throw new Error("Audio capture is not supported in this browser.");
    }

    const context = new AudioContextConstructor({sampleRate: AUDIO_TARGET_SAMPLE_RATE});
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(AUDIO_PROCESS_BUFFER_SIZE, 1, 1);

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      event.outputBuffer.getChannelData(0).fill(0);
      handleAudioFrame(input.slice(), context.sampleRate);
    };

    source.connect(processor);
    processor.connect(context.destination);
    await context.resume();

    audioRuntimeRef.current = {stream, context, source, processor};
  }

  async function stopAudioBouncer() {
    const runtime = audioRuntimeRef.current;
    audioRuntimeRef.current = null;

    if (runtime) {
      runtime.processor.onaudioprocess = null;
      runtime.source.disconnect();
      runtime.processor.disconnect();
      runtime.stream.getTracks().forEach((track) => track.stop());
      await runtime.context.close().catch(() => undefined);
    }

    resetAudioBouncer();
    setVoiceLevel(0);
    resetQuietNapStats(false);
  }

  async function startLive() {
    setError("");
    setLiveState("starting");
    let createdSessionId: string | null = null;
    try {
      const created = await createLiveSession();
      createdSessionId = created.session.id;
      await openLiveStream(created.session.id);
      isStoppingRef.current = false;
      resetAudioBouncer();
      resetQuietNapStats(true);
      lastVoiceAtRef.current = Date.now();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      await startAudioBouncer(stream);

      setSessionId(created.session.id);
      activeSessionIdRef.current = created.session.id;
      setContextSendCount(0);
      setStartedAt(Date.now());

      setLiveState("live");
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "Could not start Live.");
      await stopAudioBouncer();
      await closeLiveStream();
      if (createdSessionId) {
        await stopLiveSession(createdSessionId).catch(() => undefined);
      }
      activeSessionIdRef.current = null;
      setLiveState("idle");
    }
  }

  async function stopLive() {
    if (!sessionId) {
      return;
    }

    setLiveState("stopping");
    isStoppingRef.current = true;
    closeAudioGate();
    await stopAudioBouncer();
    await closeLiveStream();
    await stopLiveSession(sessionId);
    activeSessionIdRef.current = null;
    setStartedAt(null);
    setLiveState("idle");
  }

  function toggleLive() {
    if (liveState === "idle") {
      void startLive();
      return;
    }

    if (liveState === "live") {
      void stopLive();
    }
  }

  const isLive = liveState === "live";
  const elapsedSeconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const elapsed = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, "0")}`;
  const currentQuietNapMs =
    isLive && isResting && quietNapStartedAtRef.current !== null
      ? quietNappedMs + Math.max(0, now - quietNapStartedAtRef.current)
      : quietNappedMs;
  const quietNapSeconds = Math.max(0, Math.floor(currentQuietNapMs / 1000));
  const quietNap =
    quietNapSeconds < 60
      ? `${quietNapSeconds}s`
      : `${Math.floor(quietNapSeconds / 60)}:${String(quietNapSeconds % 60).padStart(2, "0")}`;
  const isSpeaking = isLive && voiceLevel > VOICE_WAKE_LEVEL;
  const helperText =
    "Start Live, keep working, ask later like I was there.";
  const orbStyle = {
    "--voice-scale": String(1 + voiceLevel * 0.12),
    "--voice-glow": `${Math.round(20 + voiceLevel * 82)}px`,
    "--voice-opacity": String(0.22 + voiceLevel * 0.62),
    "--voice-level": String(voiceLevel),
  } as CSSProperties;

  return (
    <main className="live-shell">
      <nav className="topbar">
        <div>
          <strong>Panda Live</strong>
        </div>
        <div className="topbar-actions">
          <button className="ghost small" onClick={() => setActiveView("settings")}>
            <Settings size={17} />
            Settings
          </button>
          <button className="ghost small" onClick={() => void authClient.signOut()}>
            Sign out
          </button>
        </div>
      </nav>

      {activeView === "settings" ? (
        <GatewaySettingsPanel onBack={() => setActiveView("live")} />
      ) : (
        <section className="stage">
          <div className="live-copy">
            <p className="eyebrow">Live context</p>
            <h1>Tap the bubble</h1>
            <p>{helperText}</p>
          </div>

          <div className="orb-field">
            {!isLive ? (
              <span className="tap-arrow">
                <span>tap to go live</span>
                <svg aria-hidden="true" viewBox="0 0 126 74" focusable="false">
                  <path className="tap-arrow-line" d="M4 9 C36 11 64 10 82 27 C94 38 96 51 92 63" />
                  <path className="tap-arrow-head" d="M80 53 L92 63 L106 56" />
                </svg>
              </span>
            ) : null}
            <button
              className={`orb-button ${isLive ? "is-live" : ""} ${isResting ? "is-resting" : ""} ${isSpeaking ? "is-speaking" : ""}`}
              type="button"
              onClick={toggleLive}
              disabled={liveState === "starting" || liveState === "stopping"}
              style={orbStyle}
              aria-label={isLive ? "Stop Live" : "Start Live"}
            >
              <span className="speech-wave wave-one" />
              <span className="speech-wave wave-two" />
              <span className="speech-wave wave-three" />
              <span className="pearl-surface">
                <span className="pearl-glass" />
                <span className="pearl-shine" />
                <span className="orb-core">{isLive ? <X size={38} /> : <Mic size={38} />}</span>
              </span>
              <span className="tap-hint">{isLive ? "stop live" : "go live"}</span>
            </button>
          </div>

          <div className="session-peek" aria-live="polite">
            <div className="stat-card stat-time">
              <span className="stat-icon">
                <Clock3 size={21} />
              </span>
              <strong>{isLive ? elapsed : "0:00"}</strong>
              <span>time present</span>
            </div>
            <div className="stat-card stat-pieces">
              <span className="stat-icon">
                <PackageCheck size={21} />
              </span>
              <strong>{contextSendCount}</strong>
              <span>gateway sends</span>
            </div>
            <div className="stat-card stat-nap">
              <span className="stat-icon">
                <Moon size={21} />
              </span>
              <strong>{quietNap}</strong>
              <span>quiet nap</span>
            </div>
          </div>
        </section>
      )}

      {error ? <div className="toast">{error}</div> : null}
    </main>
  );
}

function App() {
  const session = authClient.useSession();
  const [hasPasskey, setHasPasskey] = useState<boolean | null>(null);

  useEffect(() => {
    if (!session.data?.user) {
      setHasPasskey(null);
      return;
    }

    void authClient.passkey.listUserPasskeys().then((result: {data?: unknown[] | null}) => {
      setHasPasskey(Boolean(result.data?.length));
    });
  }, [session.data?.user]);

  if (session.isPending) {
    return <main className="auth-shell">Loading...</main>;
  }

  if (!session.data?.user) {
    return <LoginPanel />;
  }

  if (hasPasskey === false) {
    return <PasskeyGate />;
  }

  return <LiveApp />;
}

createRoot(document.getElementById("root")!).render(<App />);
