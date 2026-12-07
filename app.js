const API = "https://notify-api-six.vercel.app";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const S = {
  token: localStorage.getItem("notify.token") || null,
  email: localStorage.getItem("notify.email") || "",
  apps: [], app: null, keys: [], subs: [], events: [], stats: null,
  requests: {}, openSub: null, event: null, keyPlain: null,
  view: "overview", stream: null, streamSub: null, workerTimer: null, streamState: "idle",
};

/* ---------- plumbing ---------- */

function toast(msg, kind) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : "");
  el.textContent = msg;
  box.append(el);
  setTimeout(() => el.remove(), 3800);
}

async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (S.token) headers.authorization = "Bearer " + S.token;
  const res = await fetch(API + path, { ...opts, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body && body.error && body.error.message) || res.statusText || "Request failed";
    const err = new Error(message);
    err.status = res.status;
    if (res.status === 401 && S.token) signOut();
    throw err;
  }
  return body;
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.append(ta); ta.select();
    document.execCommand("copy"); ta.remove(); return true;
  }
}

document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-copy]");
  if (!btn) return;
  ev.preventDefault();
  const value = btn.getAttribute("data-copy");
  await copy(value);
  const was = btn.textContent;
  btn.classList.add("done");
  btn.textContent = "copied";
  setTimeout(() => { btn.classList.remove("done"); btn.textContent = was; }, 1200);
});

const fmtTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};
const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};
const shortId = (id) => String(id || "").slice(0, 8);

/* ---------- auth ---------- */

let authMode = "in";

function setAuthMode(mode) {
  authMode = mode;
  $("#tabIn").setAttribute("aria-selected", String(mode === "in"));
  $("#tabUp").setAttribute("aria-selected", String(mode === "up"));
  $("#authTitle").textContent = mode === "in" ? "Sign in" : "Create your account";
  $("#authSub").textContent = mode === "in"
    ? "Your applications, subscribers and delivery logs."
    : "An application, an API key and a receiver come with it.";
  $("#authBtn").textContent = mode === "in" ? "Sign in" : "Create account";
  $("#password").autocomplete = mode === "in" ? "current-password" : "new-password";
  $("#authErr").textContent = "";
}

function showAuth() {
  $("#boot").classList.add("hide");
  $("#console").classList.add("hide");
  $("#auth").classList.remove("hide");
  $("#email").value = S.email || "";
  setTimeout(() => ($("#email").value ? $("#password") : $("#email")).focus(), 60);
}

async function submitAuth(ev) {
  ev.preventDefault();
  const email = $("#email").value.trim();
  const password = $("#password").value;
  const btn = $("#authBtn");
  $("#authErr").textContent = "";
  btn.disabled = true;
  btn.textContent = authMode === "in" ? "Signing in…" : "Creating…";
  try {
    const path = authMode === "in" ? "/v1/auth/login" : "/v1/auth/signup";
    const out = await api(path, { method: "POST", body: JSON.stringify({ email, password }) });
    S.token = out.token;
    S.email = out.user.email;
    localStorage.setItem("notify.token", S.token);
    localStorage.setItem("notify.email", S.email);
    if (out.key) {
      S.keyPlain = out.key.key;
      localStorage.setItem("notify.app", out.application.id);
    }
    await enterConsole();
    if (out.key) toast("Account created. Your API key is shown once on the overview.", "ok");
  } catch (err) {
    $("#authErr").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === "in" ? "Sign in" : "Create account";
  }
}

function signOut() {
  stopStream();
  clearInterval(S.workerTimer);
  S.token = null; S.app = null; S.apps = []; S.keyPlain = null;
  localStorage.removeItem("notify.token");
  localStorage.removeItem("notify.app");
  showAuth();
}

/* ---------- console ---------- */

async function enterConsole() {
  const me = await api("/v1/me");
  S.apps = me.applications || [];
  S.email = me.user.email;
  localStorage.setItem("notify.email", S.email);
  $("#whoEmail").textContent = S.email;
  if (!S.apps.length) {
    const created = await api("/v1/apps", { method: "POST", body: JSON.stringify({ name: "Default application" }) });
    S.apps = [{ ...created.application, subscriberCount: 0, eventCount: 0, keyCount: 1 }];
    S.keyPlain = created.key.key;
  }
  const wanted = localStorage.getItem("notify.app");
  S.app = S.apps.find((a) => a.id === wanted) || S.apps[0];
  localStorage.setItem("notify.app", S.app.id);
  $("#boot").classList.add("hide");
  $("#auth").classList.add("hide");
  $("#console").classList.remove("hide");
  $("#appPick").innerHTML = S.apps.map((a) => `<option value="${a.id}"${a.id === S.app.id ? " selected" : ""}>${esc(a.name)}</option>`).join("");
  await refreshAll();
  startWorker();
}

async function refreshAll() {
  if (!S.app) return;
  const [detail, subs, events] = await Promise.all([
    api(`/v1/apps/${S.app.id}`),
    api(`/v1/apps/${S.app.id}/subscribers`),
    api(`/v1/apps/${S.app.id}/events?limit=40`),
  ]);
  S.app = { ...S.app, ...detail.application };
  S.keys = detail.keys || [];
  S.stats = detail.stats;
  S.subs = subs.data || [];
  S.events = events.data || [];
  $("#keyPrefix").textContent = (S.keys[0] && S.keys[0].prefix) || "no key";
  $("#nSubs").textContent = S.subs.length;
  $("#nEvents").textContent = S.events.length;
  $("#nKeys").textContent = S.keys.filter((k) => !k.revokedAt).length;
  paintWorker();
  render();
}

function paintWorker() {
  const st = S.stats || {};
  $("#workerState").textContent = `${st.pending || 0} pending · ${st.dueNow || 0} due`;
}

async function runWorker(silent) {
  if (!S.app) return;
  const btn = $("#workerBtn");
  btn.disabled = true;
  try {
    const out = await api(`/v1/apps/${S.app.id}/queue/process`, { method: "POST", body: JSON.stringify({ limit: 20 }) });
    const results = out.results || [];
    const ok = results.filter((r) => r.delivered).length;
    if (!silent) toast(results.length ? `${results.length} attempt(s), ${ok} delivered` : "Nothing due right now", results.length ? "ok" : "");
    await refreshAll();
  } catch (err) {
    if (!silent) toast(err.message, "bad");
  } finally {
    btn.disabled = false;
  }
}

function startWorker() {
  clearInterval(S.workerTimer);
  S.workerTimer = setInterval(() => {
    if (document.hidden || !S.app) return;
    api(`/v1/apps/${S.app.id}/queue/stats`).then((st) => {
      S.stats = st;
      paintWorker();
      if (st.dueNow > 0) runWorker(true);
    }).catch(() => {});
  }, 10000);
}

/* ---------- render ---------- */

function setView(view) {
  S.view = view;
  $$(".nav").forEach((n) => n.setAttribute("aria-current", String(n.dataset.view === view)));
  if (view !== "stream") stopStream();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function render() {
  const main = $("#main");
  if (S.view === "overview") main.innerHTML = viewOverview();
  if (S.view === "subscribers") main.innerHTML = viewSubscribers();
  if (S.view === "events") main.innerHTML = viewEvents();
  if (S.view === "stream") main.innerHTML = viewStream();
  if (S.view === "keys") main.innerHTML = viewKeys();
  wire();
}

function viewOverview() {
  const st = S.stats || {};
  const events = S.events.length;
  const last = S.events[0];
  const keyLine = S.keyPlain || "nkey_live_…";
  const curl = `curl -X POST ${API}/v1/events \\
  -H "authorization: Bearer ${keyLine}" \\
  -H "content-type: application/json" \\
  -d '{"topic":"orders.created","payload":{"orderId":"ord_1001","amountCents":4200}}'`;
  return `
  <div class="view-h">
    <div>
      <h1>${esc(S.app.name)}</h1>
      <p class="sub">One publish fans out to every matching subscriber in a single transaction. Each delivery is attempted immediately, retried with exponential backoff, and dead-lettered if it never lands.</p>
    </div>
    <div class="act">
      <button class="btn" data-go="subscribers" type="button">Add a subscriber</button>
      <button class="btn pri" data-go="events" type="button">Publish an event</button>
    </div>
  </div>

  ${S.keyPlain ? `<div class="once" style="margin-bottom:12px">
    <div class="k">Your API key · shown once</div>
    <div class="v"><code id="plainKey">${esc(S.keyPlain)}</code><button class="copy" data-copy="${esc(S.keyPlain)}" type="button">copy</button></div>
    <div class="sub dim" style="margin-top:8px">Only its hash is stored. If you lose it, mint a new one under API keys.</div>
  </div>` : ""}

  <div class="grid g3" style="margin-bottom:12px">
    <div class="stat"><div class="k">Events published</div><div class="v">${events}<small>latest 40</small></div></div>
    <div class="stat ok"><div class="k">Delivered</div><div class="v">${st.delivered || 0}<small>attempts ok</small></div></div>
    <div class="stat warn"><div class="k">Pending</div><div class="v">${st.pending || 0}<small>${st.dueNow || 0} due now</small></div></div>
    <div class="stat bad"><div class="k">Dead letters</div><div class="v">${st.deadLetters || 0}<small>gave up</small></div></div>
  </div>

  <div class="grid g2">
    <section class="card">
      <div class="card-h"><span class="t">Publish from your terminal</span><span class="sp"></span><button class="copy" data-copy="${esc(curl)}" type="button">copy curl</button></div>
      <div class="card-b">
        <pre class="code">${esc(curl)}</pre>
        <div class="note" style="margin-top:10px"><span>Every publish returns the event id, how many subscribers matched, and the result of the first attempt on each.</span></div>
      </div>
    </section>

    <section class="card">
      <div class="card-h"><span class="t">Last events</span><span class="sp"></span><button class="btn sm gh" data-go="events" type="button">All events</button></div>
      ${events ? `<table class="tbl"><thead><tr><th>Topic</th><th>When</th><th class="r">Delivered</th></tr></thead><tbody>
        ${S.events.slice(0, 6).map((e) => `<tr><td><a href="#events" data-event="${e.id}"><span class="tag">${esc(e.topic)}</span></a></td>
          <td class="mono-s">${fmtTime(e.createdAt)}</td>
          <td class="r mono-s">${e.delivered}/${e.deliveries}</td></tr>`).join("")}
      </tbody></table>` : `<div class="emp">No events yet. Publish one to see it land.</div>`}
    </section>
  </div>`;
}

/* ---------- view wiring ---------- */

/* ---------- subscribers ---------- */

function statusTag(d) {
  if (d.status === "delivered") return `<span class="tag ok">delivered</span>`;
  if (d.status === "dead") return `<span class="tag bad">dead</span>`;
  return `<span class="tag warn">pending</span>`;
}

function viewSubscribers() {
  const rows = S.subs.map((s) => {
    const open = S.openSub === s.id;
    const reqs = S.requests[s.id];
    return `
    <tr>
      <td><b style="font-weight:500">${esc(s.name)}</b><div class="mono-s">${s.active ? "active" : "paused"} · ${s.deliveredCount} delivered · ${s.deadCount} dead</div></td>
      <td class="ellip" style="max-width:260px"><span class="mono-s">${esc(s.url)}</span></td>
      <td>${(s.topics || []).map((t) => `<span class="tag">${esc(t)}</span>`).join(" ") || `<span class="dim">all topics</span>`}</td>
      <td class="r" style="white-space:nowrap">
        <button class="btn sm gh" data-act="test" data-id="${s.id}" type="button">Send test</button>
        <button class="btn sm gh" data-act="open" data-id="${s.id}" type="button">${open ? "Hide" : "Details"}</button>
      </td>
    </tr>
    ${open ? `<tr><td colspan="4" style="background:#0a0c0f">
      <div class="grid g2" style="padding:6px 0">
        <div class="stack">
          <div><div class="f">Endpoint</div><div class="mono-s" style="display:flex;gap:6px;align-items:center"><span class="ellip" style="max-width:340px">${esc(s.url)}</span><button class="copy" data-copy="${esc(s.url)}" type="button">copy</button></div></div>
          <div><div class="f">Signing secret</div><div class="mono-s" style="display:flex;gap:6px;align-items:center"><span id="sec-${s.id}">${esc((s.secret || "").slice(0, 14))}••••••••</span>
            <button class="copy" data-act="reveal" data-id="${s.id}" type="button">reveal</button>
            <button class="copy" data-copy="${esc(s.secret || "")}" type="button">copy</button></div></div>
          <div><div class="f">Built-in receiver</div><div class="mono-s" style="display:flex;gap:6px;align-items:center"><span class="ellip" style="max-width:340px">${esc(s.receiverUrl || "—")}</span>${s.receiverUrl ? `<button class="copy" data-copy="${esc(s.receiverUrl)}" type="button">copy</button>` : ""}</div></div>
          <div class="mono-s">Last request: ${s.lastReceivedAt ? fmtDate(s.lastReceivedAt) : "never"}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn sm" data-act="fail" data-id="${s.id}" type="button">Fail next 2 attempts</button>
            <button class="btn sm gh" data-act="pause" data-id="${s.id}" data-active="${s.active}" type="button">${s.active ? "Pause" : "Resume"}</button>
            <button class="btn sm gh danger" data-act="del" data-id="${s.id}" type="button">Delete</button>
          </div>
        </div>
        <div>
          <div class="f">Requests received by the built-in receiver</div>
          ${reqs === undefined ? `<div class="emp">loading…</div>` : reqs.length ? `<table class="tbl"><thead><tr><th>Topic</th><th>Signature</th><th class="r">Code</th><th class="r">At</th></tr></thead><tbody>
            ${reqs.map((r) => `<tr><td class="mono-s">${esc(r.topic || "—")}</td>
              <td>${r.signatureValid ? `<span class="tag ok">valid</span>` : `<span class="tag bad">invalid</span>`}</td>
              <td class="r mono-s">${r.statusCode}</td><td class="r mono-s">${fmtTime(r.createdAt)}</td></tr>`).join("")}
          </tbody></table>` : `<div class="emp">No requests yet. Point the endpoint at the receiver above, then send a test.</div>`}
        </div>
      </div>
    </td></tr>` : ""}`;
  }).join("");

  return `
  <div class="view-h">
    <div><h1>Subscribers</h1><p class="sub">Each subscriber has its own endpoint, its own signing secret and the topics it wants. Publishing writes one delivery per match.</p></div>
    <div class="act"><button class="btn pri" data-act="addToggle" type="button">Add subscriber</button></div>
  </div>

  ${S.addOpen ? `<section class="card" style="margin-bottom:12px">
    <div class="card-h"><span class="t">New subscriber</span></div>
    <div class="card-b">
      <form class="form g2" id="addSubForm" style="display:grid">
        <div><label class="f" for="subName">Name</label><input class="in" id="subName" placeholder="orders-worker" required></div>
        <div><label class="f" for="subUrl">Endpoint URL (blank uses the built-in receiver)</label><input class="in" id="subUrl" placeholder="https://example.com/hooks/notify"></div>
        <div style="grid-column:1/-1"><label class="f" for="subTopics">Topics (comma separated, empty means all)</label><input class="in" id="subTopics" placeholder="orders.created, invoices.paid"></div>
        <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center">
          <button class="btn pri" type="submit">Create subscriber</button>
          <span class="mono-s dim">A secret is generated for you. Leave the URL blank and the built-in receiver becomes the endpoint.</span>
        </div>
      </form>
    </div>
  </section>` : ""}

  <section class="card">
    ${S.subs.length ? `<table class="tbl"><thead><tr><th>Subscriber</th><th>Endpoint</th><th>Topics</th><th class="r">Actions</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="emp">No subscribers yet. Add one and give it the built-in receiver URL to watch a full delivery without writing a server.</div>`}
  </section>`;
}

/* ---------- events ---------- */

function viewEvents() {
  const detail = S.event ? `
  <section class="card" style="margin-bottom:12px">
    <div class="card-h">
      <span class="t">Event ${shortId(S.event.event.id)} · ${esc(S.event.event.topic)}</span>
      <span class="sp"></span>
      <span class="mono-s dim">${fmtDate(S.event.event.createdAt)}</span>
      <button class="btn sm gh" data-act="closeEvent" type="button">Close</button>
    </div>
    <div class="card-b grid g2">
      <div><div class="f">Payload</div><pre class="code">${esc(JSON.stringify(S.event.event.payload, null, 2))}</pre></div>
      <div>
        <div class="f">Deliveries</div>
        ${S.event.deliveries.length ? S.event.deliveries.map((d) => `
          <div style="border:1px solid var(--line);border-radius:8px;padding:10px;margin-bottom:8px">
            <div style="display:flex;align-items:center;gap:8px"><b style="font-weight:500">${esc(d.subscriber)}</b>${statusTag(d)}<span class="sp" style="flex:1"></span><span class="mono-s dim">${d.attempts.length}/${d.maxAttempts} attempts</span></div>
            <div class="mono-s" style="margin:6px 0 8px">${esc(d.url)}</div>
            ${d.attempts.length ? `<table class="tbl"><thead><tr><th>#</th><th>Code</th><th>ms</th><th>Signature</th><th class="r">At</th></tr></thead><tbody>
              ${d.attempts.map((a) => `<tr><td class="mono-s">${a.attempt}</td><td class="mono-s">${a.statusCode == null ? "—" : a.statusCode}</td><td class="mono-s">${a.durationMs}</td>
                <td class="mono-s ellip" style="max-width:120px">${esc(String(a.signature || "").slice(0, 18))}…</td><td class="r mono-s">${fmtTime(a.createdAt)}</td></tr>`).join("")}
            </tbody></table>` : `<div class="mono-s dim">No attempts recorded.</div>`}
            ${d.lastError ? `<div class="mono-s" style="color:var(--bad);margin-top:6px">${esc(d.lastError)}</div>` : ""}
          </div>`).join("") : `<div class="emp">No subscriber matched this topic.</div>`}
      </div>
    </div>
  </section>` : "";

  return `
  <div class="view-h">
    <div><h1>Events</h1><p class="sub">Publish here or from your own service with an API key. Every event keeps its deliveries and every attempt against them.</p></div>
  </div>

  <div class="grid g2" style="margin-bottom:12px">
    <section class="card">
      <div class="card-h"><span class="t">Publish an event</span></div>
      <div class="card-b">
        <form class="form" id="pubForm">
          <div><label class="f" for="pubTopic">Topic</label><input class="in" id="pubTopic" value="orders.created" list="topics" spellcheck="false"></div>
          <datalist id="topics"><option value="orders.created"></option><option value="invoices.paid"></option><option value="users.signup"></option></datalist>
          <div><label class="f" for="pubPayload">Payload (JSON)</label><textarea class="in" id="pubPayload" spellcheck="false">{"orderId":"ord_1001","amountCents":4200}</textarea></div>
          <div style="display:flex;gap:8px;align-items:center"><button class="btn pri" type="submit">Publish</button><span class="mono-s dim" id="pubHint"></span></div>
        </form>
      </div>
    </section>

    <section class="card">
      <div class="card-h"><span class="t">How fan-out works</span></div>
      <div class="card-b stack" style="font-size:12px;color:var(--muted)">
        <div><b style="color:var(--ink)">1. One transaction.</b> The event row and one delivery row per matching subscriber are written together, so the recipient set is decided by the database.</div>
        <div><b style="color:var(--ink)">2. Immediate attempt.</b> Each delivery is POSTed with an HMAC signature before publish returns. A 2xx marks it delivered.</div>
        <div><b style="color:var(--ink)">3. Backoff.</b> Anything else retries at 2s, 4s, 8s, 16s. The worker button in the header runs due retries.</div>
        <div><b style="color:var(--ink)">4. Dead letter.</b> After the fifth failed attempt the delivery is closed and copied to dead letters with its payload.</div>
      </div>
    </section>
  </div>

  ${detail}

  <section class="card">
    <div class="card-h"><span class="t">Recent events</span><span class="sp"></span><span class="mono-s dim">${S.events.length} shown</span></div>
    ${S.events.length ? `<table class="tbl"><thead><tr><th>Event</th><th>Topic</th><th>Payload</th><th class="r">Deliveries</th><th class="r">When</th></tr></thead><tbody>
      ${S.events.map((e) => `<tr data-act="event" data-id="${e.id}" style="cursor:pointer">
        <td class="mono-s">${shortId(e.id)}</td>
        <td><span class="tag acc">${esc(e.topic)}</span></td>
        <td class="mono-s ellip" style="max-width:300px">${esc(JSON.stringify(e.payload))}</td>
        <td class="r mono-s">${e.delivered}/${e.deliveries}${e.pending ? ` <span class="tag warn">${e.pending} pending</span>` : ""}${e.dead ? ` <span class="tag bad">${e.dead} dead</span>` : ""}</td>
        <td class="r mono-s">${fmtTime(e.createdAt)}</td></tr>`).join("")}
    </tbody></table>` : `<div class="emp">No events yet.</div>`}
  </section>`;
}

/* ---------- live stream ---------- */

function viewStream() {
  return `
  <div class="view-h">
    <div><h1>Live stream</h1><p class="sub">Server-sent events straight from the database: the same NOTIFY that fans out a publish, listened to on one subscriber's channel.</p></div>
    <div class="act">
      <select class="in" id="streamSub" style="width:auto;min-width:170px">${S.subs.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>
      <button class="btn pri" id="streamConnect" type="button">${S.stream ? "Reconnect" : "Connect"}</button>
      <button class="btn gh" id="streamStop" type="button">Stop</button>
    </div>
  </div>
  <section class="card">
    <div class="card-h"><span class="t">Notifications</span><span class="sp"></span><span class="tag" id="streamState"><span class="dot-live${S.streamState === "live" ? " on" : ""}"></span> ${S.streamState}</span></div>
    <div class="feed" id="streamFeed">${S.streamLines && S.streamLines.length ? S.streamLines.join("") : `<div class="emp">Connect to watch events arrive in real time.</div>`}</div>
  </section>
  <div class="note" style="margin-top:12px"><span>The stream holds one connection per subscriber for up to 50 seconds, then reconnects. Publish from the Events tab or with your API key and it appears here within a moment.</span></div>`;
}

/* ---------- keys ---------- */

function viewKeys() {
  return `
  <div class="view-h">
    <div><h1>API keys</h1><p class="sub">Keys publish events for this application. The plaintext is shown once when minted; only its SHA-256 hash is stored.</p></div>
    <div class="act"><button class="btn pri" data-act="mint" type="button">Mint a key</button></div>
  </div>

  ${S.minted ? `<div class="once" style="margin-bottom:12px">
    <div class="k">New key · copy it now</div>
    <div class="v"><code>${esc(S.minted)}</code><button class="copy" data-copy="${esc(S.minted)}" type="button">copy</button></div>
  </div>` : ""}

  <section class="card">
    <table class="tbl"><thead><tr><th>Prefix</th><th>Label</th><th>Created</th><th>Last used</th><th class="r">State</th></tr></thead><tbody>
      ${S.keys.map((k) => `<tr>
        <td class="mono-s">${esc(k.prefix)}…</td>
        <td class="mono-s">${esc(k.label)}</td>
        <td class="mono-s">${fmtDate(k.createdAt)}</td>
        <td class="mono-s">${k.lastUsedAt ? fmtDate(k.lastUsedAt) : "never"}</td>
        <td class="r">${k.revokedAt ? `<span class="tag bad">revoked</span>` : `<span class="tag ok">active</span> <button class="btn sm gh danger" data-act="revoke" data-id="${k.id}" type="button">Revoke</button>`}</td>
      </tr>`).join("")}
    </tbody></table>
  </section>

  <section class="card" style="margin-top:12px">
    <div class="card-h"><span class="t">Use a key</span></div>
    <div class="card-b"><pre class="code">curl -X POST ${API}/v1/events \\
  -H "authorization: Bearer nkey_live_…" \\
  -H "content-type: application/json" \\
  -d '{"topic":"invoices.paid","payload":{"invoiceId":"inv_2043"}}'</pre></div>
  </section>`;
}

/* ---------- actions ---------- */

async function openEvent(id) {
  try {
    S.event = await api(`/v1/apps/${S.app.id}/events/${id}`);
    setView("events");
  } catch (err) { toast(err.message, "bad"); }
}

async function toggleSub(id) {
  if (S.openSub === id) { S.openSub = null; render(); return; }
  S.openSub = id;
  S.requests[id] = undefined;
  render();
  try {
    const out = await api(`/v1/apps/${S.app.id}/subscribers/${id}/requests`);
    S.requests[id] = out.data || [];
  } catch (err) { S.requests[id] = []; }
  render();
}

async function subscriberAction(act, id, el) {
  try {
    if (act === "test") {
      const out = await api(`/v1/apps/${S.app.id}/subscribers/${id}/test`, { method: "POST", body: "{}" });
      const a = out.attempts && out.attempts[0];
      toast(a ? `Test sent: ${a.statusCode} in ${a.durationMs}ms` : "Test published, no attempt yet", a && a.delivered ? "ok" : "bad");
      await refreshAll();
    }
    if (act === "fail") {
      await api(`/v1/apps/${S.app.id}/subscribers/${id}`, { method: "PATCH", body: JSON.stringify({ failNext: 2 }) });
      toast("Next 2 attempts will fail, so you can watch the backoff", "ok");
      await refreshAll();
    }
    if (act === "pause") {
      const active = el.getAttribute("data-active") === "true";
      await api(`/v1/apps/${S.app.id}/subscribers/${id}`, { method: "PATCH", body: JSON.stringify({ active: !active }) });
      toast(active ? "Subscriber paused" : "Subscriber resumed", "ok");
      await refreshAll();
    }
    if (act === "del") {
      await api(`/v1/apps/${S.app.id}/subscribers/${id}`, { method: "DELETE" });
      toast("Subscriber deleted", "ok");
      S.openSub = null;
      await refreshAll();
    }
    if (act === "reveal") {
      const sub = S.subs.find((s) => s.id === id);
      const node = $("#sec-" + id);
      if (node && sub) node.textContent = sub.secret;
    }
  } catch (err) { toast(err.message, "bad"); }
}

function wire() {
  $$("[data-go]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.go)));
  $$("[data-event]").forEach((b) => b.addEventListener("click", (ev) => { ev.preventDefault(); openEvent(b.dataset.event); }));

  $$("[data-act]").forEach((el) => {
    const act = el.dataset.act;
    if (act === "event") { el.addEventListener("click", () => openEvent(el.dataset.id)); return; }
    if (act === "addToggle") { el.addEventListener("click", () => { S.addOpen = true; render(); setTimeout(() => $("#subName") && $("#subName").focus(), 40); }); return; }
    if (act === "closeEvent") { el.addEventListener("click", () => { S.event = null; render(); }); return; }
    if (act === "open") { el.addEventListener("click", () => toggleSub(el.dataset.id)); return; }
    if (act === "reveal") { el.addEventListener("click", () => subscriberAction("reveal", el.dataset.id, el)); return; }
    if (act === "mint") { el.addEventListener("click", () => mintKey()); return; }
    if (act === "revoke") { el.addEventListener("click", () => revokeKey(el.dataset.id)); return; }
    if (["test", "fail", "pause", "del"].includes(act)) el.addEventListener("click", () => subscriberAction(act, el.dataset.id, el));
  });

  const addForm = $("#addSubForm");
  if (addForm) addForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const topics = $("#subTopics").value.split(",").map((t) => t.trim()).filter(Boolean);
    try {
      const out = await api(`/v1/apps/${S.app.id}/subscribers`, {
        method: "POST",
        body: JSON.stringify({ name: $("#subName").value.trim(), url: $("#subUrl").value.trim(), topics }),
      });
      toast("Subscriber created. Its secret and receiver URL are in Details.", "ok");
      S.addOpen = false;
      S.openSub = out.data.id;
      await refreshAll();
      await toggleSub(out.data.id);
    } catch (err) { toast(err.message, "bad"); }
  });

  const pubForm = $("#pubForm");
  if (pubForm) pubForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let payload;
    try { payload = JSON.parse($("#pubPayload").value || "{}"); }
    catch (_) { $("#pubHint").textContent = "Payload is not valid JSON"; return; }
    $("#pubHint").textContent = "publishing…";
    try {
      const out = await api(`/v1/apps/${S.app.id}/events`, {
        method: "POST",
        body: JSON.stringify({ topic: $("#pubTopic").value.trim(), payload }),
      });
      const first = (out.attempts || [])[0];
      $("#pubHint").textContent = `${out.matchedSubscribers} matched` + (first ? ` · first attempt ${first.statusCode}` : "");
      toast(`Published to ${out.matchedSubscribers} subscriber(s)`, "ok");
      await refreshAll();
      await openEvent(out.event.id);
    } catch (err) {
      $("#pubHint").textContent = err.message;
    }
  });

  const connect = $("#streamConnect");
  if (connect) connect.addEventListener("click", () => startStream());
  const stop = $("#streamStop");
  if (stop) stop.addEventListener("click", () => { stopStream(); setStreamState("idle"); });
}

async function mintKey() {
  try {
    const out = await api(`/v1/apps/${S.app.id}/keys`, { method: "POST", body: JSON.stringify({ label: "console" }) });
    S.minted = out.key;
    toast("Key minted. Copy it now, it is shown once.", "ok");
    await refreshAll();
    setView("keys");
  } catch (err) { toast(err.message, "bad"); }
}

async function revokeKey(id) {
  try {
    await api(`/v1/apps/${S.app.id}/keys/${id}`, { method: "DELETE" });
    toast("Key revoked", "ok");
    await refreshAll();
  } catch (err) { toast(err.message, "bad"); }
}

/* ---------- live stream ---------- */

S.streamLines = [];

function setStreamState(state) {
  S.streamState = state;
  const tag = $("#streamState");
  if (!tag) return;
  const dot = state === "live" ? " on" : "";
  tag.innerHTML = `<span class="dot-live${dot}"></span> ${state}`;
}

function stopStream() {
  if (S.stream) { try { S.stream.abort(); } catch (_) {} S.stream = null; }
}

async function startStream() {
  const pick = $("#streamSub");
  if (!pick || !pick.value) { toast("Add a subscriber first", "bad"); return; }
  stopStream();
  const ctrl = new AbortController();
  S.stream = ctrl;
  S.streamSub = pick.value;
  setStreamState("connecting");
  const feed = $("#streamFeed");
  try {
    const res = await fetch(`${API}/v1/apps/${S.app.id}/stream?subscriber=${encodeURIComponent(pick.value)}&seconds=45`, {
      headers: { authorization: "Bearer " + S.token },
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error("stream refused (" + res.status + ")");
    setStreamState("live");
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        handleSse(chunk);
      }
    }
    if (S.stream === ctrl) {
      setStreamState("reconnecting");
      setTimeout(() => { if (S.stream === ctrl) startStream(); }, 700);
    }
  } catch (err) {
    if (S.stream === ctrl) { S.stream = null; setStreamState("idle"); toast(err.message, "bad"); }
  }
}

function handleSse(chunk) {
  const lines = chunk.split("\n");
  let event = "message";
  let data = "";
  for (const line of lines) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (event !== "notification" || !data) return;
  let msg;
  try { msg = JSON.parse(data); } catch (_) { return; }
  const row = `<div class="row new"><span class="tag acc">${esc(msg.topic)}</span>
    <span class="mono-s ellip">event ${shortId(msg.eventId)} · delivery ${shortId(msg.deliveryId)} · ${esc(JSON.stringify(msg.payload)).slice(0, 90)}</span>
    <span class="mono-s dim">${fmtTime(msg.at || new Date().toISOString())}</span></div>`;
  S.streamLines.unshift(row);
  S.streamLines = S.streamLines.slice(0, 40);
  const feed = $("#streamFeed");
  if (feed) {
    if (feed.querySelector(".emp")) feed.innerHTML = "";
    feed.insertAdjacentHTML("afterbegin", row);
    while (feed.children.length > 40) feed.lastElementChild.remove();
  }
}

/* ---------- boot ---------- */

async function boot() {
  if (!S.token) return showAuth();
  try {
    await enterConsole();
  } catch (err) {
    S.token = null;
    localStorage.removeItem("notify.token");
    showAuth();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  $("#authForm").addEventListener("submit", submitAuth);
  $("#tabIn").addEventListener("click", () => setAuthMode("in"));
  $("#tabUp").addEventListener("click", () => setAuthMode("up"));
  $("#signOut").addEventListener("click", signOut);
  $("#workerBtn").addEventListener("click", () => runWorker(false));
  $("#appPick").addEventListener("change", async (ev) => {
    S.app = S.apps.find((a) => a.id === ev.target.value);
    localStorage.setItem("notify.app", S.app.id);
    S.openSub = null; S.event = null; S.streamLines = [];
    await refreshAll();
  });
  $$(".nav").forEach((n) => n.addEventListener("click", (ev) => { ev.preventDefault(); setView(n.dataset.view); }));
  window.addEventListener("hashchange", () => {
    const v = location.hash.replace("#", "");
    if (["overview", "subscribers", "events", "stream", "keys"].includes(v) && v !== S.view) setView(v);
  });
  boot();
});
