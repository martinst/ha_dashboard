const $ = (id) => document.getElementById(id);
const dialog = $("controls");
const devices = $("devices");
const panelTitles = { air: "Air conditioning", blinds: "Blinds", doors: "Doors" };
const groupRoutes = { air: "groups", blinds: "cover-groups", doors: "door-groups" };
const state = { air: [], blinds: [], doors: [] };
const ready = { air: false, blinds: false, doors: false };
let doorSignIn = false;
let activePanel;
let confirmation;
let sending = false;
let controlRequest;
let renderedPanel = "";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long", day: "numeric", month: "long",
});
const temperatureFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});

function updateClock() {
  const now = new Date();
  $("date").textContent = dateFormat.format(now);
  $("time").textContent = clockFormat.format(now);
  $("time").dateTime = now.toTimeString().slice(0, 5);
}

async function request(path, command) {
  const response = await fetch(path, {
    cache: "no-store",
    signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(12000) : undefined,
    ...(command && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function updateTemperature() {
  try {
    const { readings } = await request("/api/tablet/daikin");
    const temperatures = readings.filter(Number.isFinite);
    if (!temperatures.length) throw new Error("No readings");
    const average = temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length;
    $("temperature").textContent = `${temperatureFormat.format(average)}°`;
  } catch {
    $("temperature").textContent = "—";
  }
}

function readingText(sensor) {
  return Number.isFinite(sensor?.temp)
    ? `${temperatureFormat.format(sensor.temp)}${sensor.unit ?? "°"}` : "—";
}

async function loadClimateAndBlinds() {
  try {
    const payload = await request("/api/state");
    state.air = payload.groups;
    state.blinds = payload.cover_groups;
    $("pool-temperature").textContent = readingText(payload.temperatures?.pool);
    $("outdoor-temperature").textContent = readingText(payload.temperatures?.outdoor);
    ready.air = ready.blinds = true;
  } catch {
    ready.air = ready.blinds = false;
    $("pool-temperature").textContent = "—";
    $("outdoor-temperature").textContent = "—";
  }
  $("connection").toggleAttribute("data-ready", ready.air);
  $("connection").textContent = ready.air ? "Connected" : "Home Assistant offline";
}

async function loadDoors() {
  try {
    state.doors = (await request("/api/doors")).groups;
    doorSignIn = false;
    ready.doors = true;
  } catch (error) {
    doorSignIn = error.message === "401";
    if (doorSignIn) state.doors = [];
    ready.doors = false;
    confirmation = undefined;
  }
}

function unitsIn(groups) {
  return [...new Map(groups.flatMap(({ units }) =>
    units.map((unit) => [unit.entity_id, unit]))).values()];
}

function isNestSetback(unit) {
  return unit.entity_id === "climate.kitchen" && unit.mode === "heat" && unit.target_temp === 9;
}

function isAirOn(unit) {
  return unit.available && Boolean(unit.mode) && unit.mode !== "off" && !isNestSetback(unit);
}

function renderSummaries() {
  for (const panel of Object.keys(panelTitles)) {
    const units = unitsIn(state[panel]).filter((unit) => unit.available);
    let summary = "Unavailable";
    if (panel === "doors" && doorSignIn) summary = "Sign in to control";
    else if (ready[panel] && units.length) {
      if (panel === "air") summary = `${units.filter(isAirOn).length} on`;
      if (panel === "blinds") summary = `${units.length} available`;
      if (panel === "doors") summary = `${units.filter((unit) => unit.state === "locked").length} of ${units.length} locked`;
    }
    $(`${panel}-summary`).textContent = summary;
  }
}

async function pollControls() {
  // Share in-flight reads so an older response cannot overwrite a newer poll.
  if (!controlRequest) {
    controlRequest = Promise.all([
      loadClimateAndBlinds().then(refreshControls),
      loadDoors().then(refreshControls),
    ]).finally(() => { controlRequest = undefined; });
  }
  return controlRequest;
}

function refreshControls() {
  renderSummaries();
  renderPanel();
}

function action(label, handler, disabled = false) {
  const button = element("button", label);
  button.type = "button";
  button.disabled = disabled;
  button.addEventListener("click", handler);
  return button;
}

async function send(path, command) {
  if (sending) return;
  sending = true;
  confirmation = undefined;
  $("feedback").textContent = "Sending…";
  renderPanel();
  try {
    const result = await request(path, command);
    $("feedback").textContent = result.failed?.length
      ? `${result.succeeded} of ${result.total} updated` : "Command sent";
  } catch (error) {
    $("feedback").textContent = error.message === "401"
      ? "Your session expired. Sign in again to control doors."
      : "Could not send command. Try again.";
  } finally {
    // Wait out any snapshot that began before the command completed.
    await controlRequest;
    await pollControls();
    sending = false;
    renderPanel();
  }
}

function addGroupActions(section, panel, group) {
  if (group.name === "Ungrouped") return;
  const row = element("div", null, "actions");
  const endpoint = `/api/${groupRoutes[panel]}/${encodeURIComponent(group.name)}/set`;
  const actions = {
    air: [["All on", { mode: "on" }], ["All off", { mode: "off" }]],
    blinds: [["Open all", { action: "open" }], ["Close all", { action: "close" }]],
    doors: [["Lock all", { action: "lock" }]],
  };
  for (const [label, command] of actions[panel]) {
    row.append(action(label, () => send(endpoint, command), sending));
  }
  section.append(row);
}

const modes = {
  off: "Off", cool: "Cool", heat: "Heat", dry: "Dry",
  fan_only: "Fan", auto: "Auto", heat_cool: "Heat / cool",
};

function airControls(row, unit, endpoint, disabled) {
  const mode = element("select");
  mode.setAttribute("aria-label", `${unit.name} mode`);
  for (const value of new Set([unit.mode, ...unit.available_modes])) {
    if (!value) continue;
    const option = element("option", modes[value] ?? value);
    option.value = value;
    mode.append(option);
  }
  mode.value = unit.mode;
  mode.disabled = disabled || !unit.available_modes.length;
  mode.addEventListener("change", () => send(endpoint, { mode: mode.value }));
  const min = unit.min_temp ?? 16;
  const max = unit.max_temp ?? 30;
  const target = unit.target_temp ?? 22;
  const change = (delta) => send(endpoint, {
    temperature: Math.min(max, Math.max(min, target + delta)),
  });
  const lower = action("−", () => change(-0.5), disabled || target <= min);
  lower.setAttribute("aria-label", `Lower ${unit.name} target temperature`);
  const raise = action("+", () => change(0.5), disabled || target >= max);
  raise.setAttribute("aria-label", `Raise ${unit.name} target temperature`);
  row.append(mode, lower, element("span", unit.target_temp == null ? "—" : `${target}°`), raise);
}

function blindControls(row, unit, endpoint, disabled) {
  for (const command of ["open", "stop", "close"]) {
    row.append(action(capitalize(command), () => send(endpoint, { action: command }), disabled));
  }
  if (!unit.supports_position) return;
  const position = element("input");
  position.type = "range";
  position.min = 0;
  position.max = 100;
  position.value = unit.position ?? 0;
  position.disabled = disabled;
  position.setAttribute("aria-label", `${unit.name} open percentage`);
  position.addEventListener("change", () => send(endpoint, { position: Number(position.value) }));
  position.addEventListener("blur", renderPanel);
  row.append(position);
}

function doorControls(row, unit, endpoint, disabled) {
  row.append(action("Lock", () => send(endpoint, { action: "lock" }), disabled));
  for (const command of unit.supports_open ? ["open", "unlock"] : ["unlock"]) {
    const key = `${unit.entity_id}:${command}`;
    const armed = confirmation?.key === key && confirmation.until > Date.now();
    const button = action(armed ? `Tap again to ${command}` : capitalize(command), () => {
      if (confirmation?.key === key && confirmation.until > Date.now()) {
        send(endpoint, { action: command });
        return;
      }
      const next = { key, until: Date.now() + 4000 };
      confirmation = next;
      renderPanel();
      setTimeout(() => {
        if (confirmation !== next) return;
        confirmation = undefined;
        renderPanel();
      }, 4000);
    }, disabled);
    button.classList.toggle("confirm", armed);
    row.append(button);
  }
}

function capitalize(value) {
  return value ? value[0].toUpperCase() + value.slice(1) : "Unknown";
}

function renderDevice(panel, unit) {
  const tile = element("article", null, "device");
  const heading = element("div", null, "device-heading");
  let status = capitalize(unit.state);
  if (panel === "air") {
    const isOn = isAirOn(unit);
    let power = "Unavailable";
    if (unit.available) {
      if (isOn) power = `On · ${modes[unit.mode] ?? capitalize(unit.mode)}`;
      else power = isNestSetback(unit) ? "Off · 9° setback" : "Off";
    }
    const details = element("div", null, "air-status");
    details.append(element("span", power, isOn ? "power on" : "power"));
    if (Number.isFinite(unit.current_temp)) {
      details.append(element("span", `${unit.current_temp}° now`));
    }
    heading.append(element("strong", unit.name), details);
  } else {
    if (panel === "blinds" && unit.position != null) status = `${unit.position}% open`;
    heading.append(element("strong", unit.name), element("span", unit.available ? status : "Unavailable"));
  }

  const row = element("div", null, "actions");
  const domain = { air: "units", blinds: "covers", doors: "doors" }[panel];
  const endpoint = `/api/${domain}/${encodeURIComponent(unit.entity_id)}/set`;
  const controls = { air: airControls, blinds: blindControls, doors: doorControls }[panel];
  controls(row, unit, endpoint, sending || !unit.available);
  tile.append(heading, row);
  return tile;
}

function renderPanel() {
  if (!dialog.open || !activePanel) return;
  const panel = activePanel;
  const groups = state[panel];
  const view = JSON.stringify([panel, groups, ready[panel], doorSignIn, sending, confirmation]);
  if (view === renderedPanel) return;
  if (!sending && ready[panel] && devices.querySelector("input[type=range]:focus")) return;
  renderedPanel = view;

  if (panel === "doors" && doorSignIn) {
    const signIn = element("a", "Sign in with Google", "sign-in");
    signIn.href = "/auth/login?next=%2Ftablet.html%23doors";
    devices.replaceChildren(signIn);
  } else if (!ready[panel]) {
    devices.replaceChildren(element("p", "Controls unavailable. Reconnecting…"));
  } else if (!groups.some((group) => group.units.length)) {
    devices.replaceChildren(element("p", "No devices found."));
  } else {
    devices.replaceChildren(...groups.filter((group) => group.units.length).map((group) => {
      const section = element("section");
      if (group.name !== "Ungrouped") section.append(element("h2", group.name));
      addGroupActions(section, panel, group);
      section.append(...group.units.map((unit) => renderDevice(panel, unit)));
      return section;
    }));
  }
}

function openPanel(panel) {
  activePanel = panel;
  $("feedback").textContent = "";
  $("panel-title").textContent = panelTitles[panel];
  dialog.showModal();
  renderPanel();
}

dialog.addEventListener("close", () => {
  confirmation = undefined;
  renderedPanel = "";
  if (location.hash === "#doors") window.history.replaceState(null, "", location.pathname + location.search);
});
document.querySelectorAll("[data-panel]").forEach((card) => {
  card.addEventListener("click", () => openPanel(card.dataset.panel));
});

const historyDialog = $("tablet-history");
let historySlot;
let historyRequest;

async function showTemperatureHistory(range) {
  const currentRequest = Symbol();
  historyRequest = currentRequest;
  const status = $("tablet-history-status");
  const chart = $("tablet-history-chart");
  status.textContent = "Loading…";
  chart.replaceChildren();
  for (const button of $("tablet-history-ranges").children) {
    button.setAttribute("aria-pressed", String(button.dataset.range === range));
  }
  try {
    const data = await request(`/api/temperatures/${historySlot}/history?range=${range}`);
    if (historyRequest !== currentRequest || !historyDialog.open) return;
    if (!data.points.length) {
      status.textContent = "No data for this period.";
      return;
    }
    status.textContent = historySlot === "indoor" ? `History from ${data.name}` : "";
    const unit = data.unit ?? "°";
    const low = Math.min(...data.points.map((point) => point.min ?? point.mean));
    const high = Math.max(...data.points.map((point) => point.max ?? point.mean));
    const latest = data.points.at(-1).mean;
    const summary = element("div", null, "history-summary");
    for (const [label, value] of [["Low", low], ["High", high], ["Latest", latest]]) {
      summary.append(statEl(label, `${formatTemp(value)}${unit}`));
    }
    const graph = chartSvg(data);
    graph.setAttribute("role", "img");
    graph.setAttribute("aria-label", `${capitalize(historySlot)} temperature trend`);
    chart.append(summary, graph);
  } catch {
    if (historyRequest === currentRequest && historyDialog.open) {
      status.textContent = "Could not load temperature history.";
    }
  }
}

for (const [range, label] of HISTORY_RANGES) {
  const button = action(label, () => showTemperatureHistory(range));
  button.dataset.range = range;
  $("tablet-history-ranges").append(button);
}
document.querySelectorAll("[data-history]").forEach((tile) => {
  tile.addEventListener("click", () => {
    historySlot = tile.dataset.history;
    $("tablet-history-title").textContent = `${capitalize(historySlot)} temperature`;
    historyDialog.showModal();
    showTemperatureHistory("24h");
  });
});

const weatherDialog = $("weather-dialog");
const forecastHour = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const forecastDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const forecastIcons = {
  sunny: "☀️", "clear-night": "🌙", partlycloudy: "⛅", cloudy: "☁️",
  rainy: "🌧️", pouring: "🌧️", lightning: "⛈️", "lightning-rainy": "⛈️",
  snowy: "❄️", "snowy-rainy": "🌨️", hail: "🌨️", fog: "🌫️",
  windy: "💨", "windy-variant": "💨", exceptional: "⚠️",
};
const forecastLabels = { partlycloudy: "Partly cloudy", pouring: "Heavy rain" };
let forecast;

function forecastTemperature(value, unit) {
  return Number.isFinite(value) ? `${Math.round(value)}${unit ?? "°"}` : "—";
}

function weatherIcon(condition) {
  const icon = element("span", forecastIcons[condition] ?? "—", "weather-icon");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", forecastLabels[condition] ?? capitalize(condition?.replaceAll("-", " ")));
  return icon;
}

function forecastRain(entry) {
  const probability = entry.precipitation_probability;
  const amount = entry.precipitation;
  let label = "Rain forecast unavailable";
  let value = "—";
  if (Number.isFinite(probability)) {
    value = `${Math.round(probability)}%`;
    label = `${value} chance of rain`;
  } else if (Number.isFinite(amount)) {
    value = `${temperatureFormat.format(amount)} ${forecast.precipitation_unit ?? "mm"}`;
    label = `${value} forecast rainfall`;
  }
  const rain = element("span", value, "rain");
  rain.setAttribute("aria-label", label);
  return rain;
}

function renderWeather() {
  const hours = $("weather-hours");
  const days = $("weather-days");
  const nextHours = forecast?.hourly.filter((entry) => Date.parse(entry.datetime) >= Date.now()).slice(0, 6);
  if (!nextHours?.length) {
    hours.replaceChildren(element("span", "Forecast unavailable"));
  } else {
    hours.replaceChildren(...nextHours.map((entry) => {
      const cell = element("span", null, "weather-hour");
      cell.append(
        element("span", forecastHour.format(new Date(entry.datetime))),
        weatherIcon(entry.condition),
        element("strong", forecastTemperature(entry.temperature, "°")),
        forecastRain(entry),
      );
      return cell;
    }));
  }

  // A daily forecast can be stamped before the current time on the same day.
  const today = new Date().toDateString();
  const nextDays = forecast?.daily.filter((entry) => {
    const date = new Date(entry.datetime);
    return date.toDateString() === today || date.getTime() >= Date.now();
  }).slice(0, 5);
  if (!nextDays?.length) {
    days.replaceChildren(element("p", "Forecast unavailable"));
  } else {
    days.replaceChildren(...nextDays.map((entry) => {
      const day = element("div", null, "weather-day");
      const label = forecastLabels[entry.condition] ?? capitalize(entry.condition?.replaceAll("-", " "));
      const high = forecastTemperature(entry.temperature, forecast.unit);
      const low = forecastTemperature(entry.templow, forecast.unit);
      day.append(
        element("strong", forecastDay.format(new Date(entry.datetime))),
        weatherIcon(entry.condition),
        element("span", label, "weather-condition"),
        forecastRain(entry),
        element("span", `High ${high} · Low ${low}`, "weather-range"),
      );
      return day;
    }));
  }
}

async function pollWeather() {
  try {
    forecast = await request("/api/tablet/weather");
  } catch {
    forecast = undefined;
  }
  renderWeather();
  setTimeout(pollWeather, forecast ? 300000 : 60000);
}

$("weather-card").addEventListener("click", () => {
  renderWeather();
  weatherDialog.showModal();
});
pollWeather();

const fullscreen = $("fullscreen");
fullscreen.hidden = !document.fullscreenEnabled;
let wakeLock;

async function keepScreenAwake() {
  if (!document.fullscreenElement || document.hidden || !navigator.wakeLock || wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    wakeLock = lock;
    lock.addEventListener("release", () => { wakeLock = undefined; });
    if (!document.fullscreenElement) await lock.release();
  } catch {
    // A dedicated kiosk browser can manage screen sleep independently.
  }
}

fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    fullscreen.textContent = "Full screen unavailable";
  }
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
  if (document.fullscreenElement) keepScreenAwake();
  else wakeLock?.release().catch(() => {});
});
document.addEventListener("visibilitychange", keepScreenAwake);

updateClock();
setInterval(updateClock, 1000);
if (location.hash === "#doors") openPanel("doors");
pollControls();
setInterval(pollControls, 5000);

async function pollTemperature() {
  await updateTemperature();
  setTimeout(pollTemperature, 15000);
}
pollTemperature();
