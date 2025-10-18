/* Kaleido-Sync — app.js
   - PKCE auth
   - Poll currently playing & get audio analysis for sync
   - Simple visualizer modes: bars, wave, particles, abstract
   NOTE: Replace CLIENT_ID and REDIRECT_URI below before deployment.
*/

/* ======================= CONFIG ======================= */
const CLIENT_ID = "dc6b183351ec48c2abcf47eec3238618; // <<--- replace
const REDIRECT_URI = "https://github.com/rxlxtxvxst/Spotify-Music-Visualizer";   // <<--- replace (exact)
const SCOPES = [
  "user-read-playback-state",
  "user-read-currently-playing",
  // "streaming", // only required if you plan to use Web Playback SDK (Premium)
  // "user-modify-playback-state" // for transferring playback; optional
].join(" ");

const TOKEN_STORAGE_KEY = "kaleido_token_data_v1";
const PKCE_VERIFIER_KEY = "kaleido_pkce_verifier";

/* ==================== PKCE helpers ==================== */
function base64urlEncode(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256(plain) {
  const encoder = new TextEncoder();
  const data = encoder.encode(plain);
  return await window.crypto.subtle.digest("SHA-256", data);
}
function generateCodeVerifier() {
  const array = new Uint8Array(56);
  window.crypto.getRandomValues(array);
  return base64urlEncode(array);
}
async function generateCodeChallenge(verifier) {
  const hashed = await sha256(verifier);
  return base64urlEncode(hashed);
}

/* ================== Auth flow (PKCE) ================== */
async function startLogin() {
  const verifier = generateCodeVerifier();
  localStorage.setItem(PKCE_VERIFIER_KEY, verifier);
  const challenge = await generateCodeChallenge(verifier);

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    code_challenge_method: "S256",
    code_challenge: challenge,
    show_dialog: "true"
  });

  location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
}

async function exchangeCodeForToken(code) {
  const verifier = localStorage.getItem(PKCE_VERIFIER_KEY);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: verifier
  });

  const resp = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  if (!resp.ok) throw new Error("Token exchange failed: " + resp.status);
  const data = await resp.json();
  saveTokenData(data);
  return data;
}

async function refreshAccessToken(refreshToken) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: CLIENT_ID
  });
  const r = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  if (!r.ok) throw new Error("Refresh failed");
  const d = await r.json();
  // Spotify returns new access_token and maybe new refresh_token
  const store = getTokenData();
  store.access_token = d.access_token;
  if (d.refresh_token) store.refresh_token = d.refresh_token;
  store.expires_at = Date.now() + (d.expires_in * 1000);
  localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(store));
  return store;
}

function saveTokenData(data) {
  const payload = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in * 1000)
  };
  localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(payload));
}
function getTokenData() {
  const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}
async function getValidAccessToken() {
  const store = getTokenData();
  if (!store) return null;
  if (Date.now() > store.expires_at - 30000) { // refresh 30s before expiry
    try {
      return (await refreshAccessToken(store.refresh_token)).access_token;
    } catch (e) {
      console.warn("refresh failed", e);
      return null;
    }
  }
  return store.access_token;
}
function logout() {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  document.getElementById("btn-logout").hidden = true;
  document.getElementById("btn-login").hidden = false;
  setSyncStatus("Logged out");
}

/* ================== Spotify API helpers ================== */
async function apiGet(path) {
  const token = await getValidAccessToken();
  if (!token) throw new Error("No access token");
  const resp = await fetch(`https://api.spotify.com/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (resp.status === 401) {
    // token problem
    throw new Error("Unauthorized");
  }
  return resp.json();
}

/* ================ Visualizer core ==================== */
const canvas = document.getElementById("viz");
const ctx = canvas.getContext("2d");
let W = 1, H = 1;
function resize() {
  canvas.width = canvas.clientWidth * devicePixelRatio;
  canvas.height = canvas.clientHeight * devicePixelRatio;
  W = canvas.width; H = canvas.height;
}
new ResizeObserver(resize).observe(canvas);
resize();

/* UI elements */
const btnLogin = document.getElementById("btn-login");
const btnLogout = document.getElementById("btn-logout");
const trackNameEl = document.getElementById("track-name");
const trackArtistEl = document.getElementById("track-artist");
const albumArtEl = document.getElementById("album-art");
const progressEl = document.getElementById("track-progress");
const syncStatusEl = document.getElementById("sync-status");
const intensityEl = document.getElementById("intensity");
const sensitivityEl = document.getElementById("sensitivity");

btnLogin.addEventListener("click", startLogin);
btnLogout.addEventListener("click", () => { logout(); });

function setSyncStatus(s){
  syncStatusEl.textContent = s;
}

/* Visualizer state */
let vizMode = "bars";
document.querySelectorAll('input[name="mode"]').forEach(r => {
  r.addEventListener("change", e => vizMode = e.target.value);
});

/* simple particle system */
const particles = [];
function spawnParticle(x,y,a){
  particles.push({
    x,y,vx:(Math.random()-0.5)*2*a, vy:(Math.random()-0.5)*2*a,
    life:120 + Math.random()*60, r:1+Math.random()*3, color:`hsla(${Math.random()*360},80%,60%,0.9)`
  });
}
function stepParticles(delta, intensity){
  for (let i=particles.length-1;i>=0;i--){
    const p=particles[i];
    p.x += p.vx * delta * 0.6;
    p.y += p.vy * delta * 0.6;
    p.vy += 0.01 * delta;
    p.life -= delta;
    if (p.life<=0) particles.splice(i,1);
  }
}

/* fetch & caching audio analysis */
const audioAnalysisCache = {}; // trackId -> analysis
async function fetchAudioAnalysis(trackId) {
  if (!trackId) return null;
  if (audioAnalysisCache[trackId]) return audioAnalysisCache[trackId];
  try {
    const data = await apiGet(`/audio-analysis/${trackId}`);
    audioAnalysisCache[trackId] = data;
    return data;
  } catch (e) {
    console.warn("analysis fetch failed", e);
    return null;
  }
}

/* main polling loop: polls currently playing every ~1500ms */
let polling = null;
let lastTrackId = null;
let currentAnalysis = null;
let lastProgressMs = 0;
let lastFetchedAt = 0;

async function startPolling() {
  if (polling) return;
  polling = setInterval(async () => {
    try {
      const now = Date.now();
      // conservative polling every 1500-2000ms
      const playing = await apiGet("/me/player/currently-playing");
      if (!playing || Object.keys(playing).length===0) {
        setSyncStatus("No active device/playing");
        trackNameEl.textContent = "Not playing";
        trackArtistEl.textContent = "";
        albumArtEl.src = "";
        return;
      }
      setSyncStatus("Connected");

      // track info
      const item = playing.item;
      const trackId = item && item.id;
      trackNameEl.textContent = item ? item.name : "Unknown";
      trackArtistEl.textContent = item ? item.artists.map(a=>a.name).join(", ") : "";
      albumArtEl.src = item ? (item.album.images[0]?.url || "") : "";

      const progressMs = playing.progress_ms || 0;
      progressEl.textContent = `${Math.floor(progressMs/1000)}s / ${Math.floor(item.duration_ms/1000)}s`;

      // if new track, fetch audio analysis
      if (trackId && trackId !== lastTrackId) {
        currentAnalysis = await fetchAudioAnalysis(trackId);
        lastTrackId = trackId;
        lastFetchedAt = Date.now();
        // clear particle cloud on new track
        particles.length = 0;
      }

      // use audio analysis to compute an amplitude proxy
      let amp = 0.5;
      if (currentAnalysis && currentAnalysis.segments) {
        // find current segment by time
        const t = progressMs / 1000;
        // binary search would be better; linear is OK for moderate arrays
        for (let i = 0; i < currentAnalysis.segments.length; i++) {
          const s = currentAnalysis.segments[i];
          if (t >= s.start && t < s.start + s.duration) {
            // use loudness_max and timbre to build amplitude
            amp = Math.max(0, Math.min(1, (s.loudness_max + 60) / 60));
            break;
          }
        }
      }

      // make amplitude change smoother using lastProgress
      const dt = Math.abs(progressMs - lastProgressMs) / 1000;
      lastProgressMs = progressMs;

      // spark particles on beats/sections if available
      if (currentAnalysis && currentAnalysis.beats) {
        const t = progressMs / 1000;
        // find beat nearest (simple approach)
        for (let b of currentAnalysis.beats) {
          if (Math.abs(b.start - t) < 0.12) {
            // spawn a few
            for (let i=0;i<8;i++) spawnParticle(W*Math.random(), H*Math.random(), 3 + amp*6);
            break;
          }
        }
      }

      // update a global amplitude for visuals
      visualState.amp = amp;
      visualState.time = performance.now();

    } catch (err) {
      console.warn("Polling error", err);
      setSyncStatus("Error polling (check tokens / network)");
      // if unauthorized, show login
    }
  }, 1500);
}

/* small visual state & renderer */
const visualState = { amp: 0.5, time: 0 };

let lastRAF = performance.now();
function loop(now) {
  const delta = Math.min(60, (now - lastRAF) / 16.67); // approx frames
  lastRAF = now;
  // background
  const intensity = Number(intensityEl.value);
  ctx.clearRect(0,0,W,H);
  ctx.fillStyle = `rgba(4,6,10,${0.03*intensity})`;
  ctx.fillRect(0,0,W,H);

  // pick mode
  if (vizMode === "bars") renderBars(delta);
  else if (vizMode === "wave") renderWave(delta);
  else if (vizMode === "particles") renderParticles(delta);
  else if (vizMode === "abstract") renderAbstract(delta);

  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/* Bars mode */
function renderBars(delta) {
  const sens = Number(sensitivityEl.value);
  const amp = visualState.amp * sens;
  const barCount = Math.max(12, Math.floor(W/40));
  const barW = W / (barCount*1.2);
  const gap = barW * 0.2;
  for (let i=0;i<barCount;i++){
    const x = i*(barW+gap) + gap*2;
    const phase = (i/barCount) * Math.PI*2 + visualState.time*0.0005;
    const h = Math.abs(Math.sin(phase))*H*0.6*amp + (i%2?H*0.05:0);
    const g = ctx.createLinearGradient(x, H-h, x, H);
    g.addColorStop(0, `rgba(102,224,255,${0.9*amp})`);
    g.addColorStop(1, `rgba(176,108,255,${0.5*amp})`);
    ctx.fillStyle = g;
    ctx.fillRect(x, H-h, barW, h);
  }
}

/* Wave mode (abstract waveform using segments) */
function renderWave(delta) {
  const amp = visualState.amp * Number(sensitivityEl.value);
  ctx.beginPath();
  ctx.lineWidth = 2 * devicePixelRatio;
  const mid = H/2;
  ctx.moveTo(0, mid);
  for (let x=0;x<=W;x+=Math.max(1, W/480)) {
    const t = (x / W) * 2 * Math.PI;
    const noise = Math.sin(t*2 + visualState.time*0.001) * 0.5;
    const y = mid + Math.sin(t*1.5 + visualState.time*0.0006) * (mid*0.25*amp) + noise*mid*0.05;
    ctx.lineTo(x, y);
  }
  const grad = ctx.createLinearGradient(0,0,W,H);
  grad.addColorStop(0, '#66e0ff');
  grad.addColorStop(1, '#b06cff');
  ctx.strokeStyle = grad;
  ctx.stroke();
}

/* Particles */
function renderParticles(delta){
  const amp = visualState.amp * Number(sensitivityEl.value);
  // spawn slow random particles
  if (Math.random() < 0.06 * amp) {
    const x = Math.random()*W, y = Math.random()*H;
    spawnParticle(x,y, 2 + amp*8);
  }
  stepParticles(1 * delta, amp);
  for (const p of particles) {
    ctx.beginPath();
    ctx.fillStyle = p.color;
    ctx.globalAlpha = Math.max(0, p.life / 120);
    ctx.arc(p.x, p.y, p.r * devicePixelRatio, 0, Math.PI*2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* Abstract using sections (big shapes) */
function renderAbstract(delta) {
  const amp = visualState.amp * Number(sensitivityEl.value);
  if (!lastTrackId || !audioAnalysisCache[lastTrackId]) {
    // fallback to swirling rectangles
    for (let i=0;i<6;i++){
      ctx.save();
      ctx.translate(W/2, H/2);
      ctx.rotate(((i*30 + visualState.time*0.0002) * Math.PI)/180);
      ctx.fillStyle = `rgba(176,108,255,${0.08 + 0.2*Math.sin(visualState.time*0.001 + i)})`;
      ctx.fillRect(-W*0.2, -H*0.02, W*0.4, H*0.04);
      ctx.restore();
    }
    return;
  }
  const analysis = audioAnalysisCache[lastTrackId];
  const t = lastProgressMs / 1000;
  // find current section
  let section = null;
  for (let s of analysis.sections) {
    if (t >= s.start && t < s.start + s.duration) { section = s; break; }
  }
  // draw big ellipse influenced by section tempo/confidence
  const tempoFactor = section ? (section.tempo / 150) : (1);
  const conf = section ? section.confidence : 0.5;
  const radius = Math.max(50, Math.min(W,H) * 0.25 * (0.6 + amp*0.8) * tempoFactor);
  const cx = W/2, cy = H/2;
  const grd = ctx.createRadialGradient(cx,cy,0,cx,cy,radius*1.2);
  grd.addColorStop(0, `rgba(102,224,255,${0.6 + conf*0.4})`);
  grd.addColorStop(1, `rgba(11,10,18,0)`);
  ctx.fillStyle = grd;
  ctx.beginPath();
  ctx.arc(cx,cy,radius,0,Math.PI*2);
  ctx.fill();
}

/* =================== Initialization & redirect handler =================== */
async function handleRedirectIfNeeded() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  if (error) {
    console.error("Auth error", error);
    history.replaceState({}, document.title, location.pathname);
    return;
  }
  if (code) {
    try {
      await exchangeCodeForToken(code);
      history.replaceState({}, document.title, location.pathname); // remove code
      document.getElementById("btn-login").hidden = true;
      document.getElementById("btn-logout").hidden = false;
      await startPollingSafely();
    } catch (e) {
      console.error("exchange failed", e);
    }
  } else {
    // check stored token
    const store = getTokenData();
    if (store && store.access_token) {
      document.getElementById("btn-login").hidden = true;
      document.getElementById("btn-logout").hidden = false;
      await startPollingSafely();
    }
  }
}

/* wrapper to start polling with minimal safety checks */
async function startPollingSafely() {
  try {
    setSyncStatus("Initializing...");
    await startPolling();
    setSyncStatus("Ready — visualizer syncing");
  } catch (e) {
    console.warn("start polling error", e);
    setSyncStatus("Unable to poll (check auth / permissions)");
  }
}

/* on load */
handleRedirectIfNeeded().catch(e=>console.error(e));

/* expose manual center button */
document.getElementById("btn-center").addEventListener("click", () => {
  particles.length = 0;
  for (let i=0;i<60;i++) spawnParticle(W/2 + (Math.random()-0.5)*100, H/2 + (Math.random()-0.5)*100, 6);
});
