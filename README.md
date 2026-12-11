# Home Dashboard — Home Assistant App

Simple web pages for controlling AC units (climate entities) and motorized
windows (cover entities, e.g. Somfy TaHoma) and doors (lock entities, e.g. Inner Range Inception — behind Google sign-in) configured in Home Assistant.
Stripped-down controls with big touch targets, no HA login — made for family
use on phones, reachable over your LAN or VPN (e.g. the Tailscale app).

This repository is a Home Assistant **app repository** (add-on repository)
containing one app: [`ac_dashboard`](ac_dashboard/).

## Install (Home Assistant OS / Supervised)

1. In Home Assistant: **Settings → Apps** (called Add-ons in older HA versions)
2. Top-right **⋮ menu → Repositories**, add:
   `https://github.com/martinst/ha_dashboard`
3. Refresh the store, open **Home Dashboard**, click **Install**
   (the image builds on the device — takes a few minutes on a Pi)
4. In the app's **Configuration** tab, define your groups
   (see [DOCS](ac_dashboard/DOCS.md) for the format)
5. **Start** the app, then open `http://<your-ha-host>:8088`
   (or click **Open Web UI**)

No access token setup is needed — the app talks to Home Assistant through
the Supervisor.

## Security

The dashboard has **no authentication** — it relies on being reachable only
via your LAN/VPN. Do not port-forward port 8088 to the internet.

## Local development

```bash
cd ac_dashboard
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
cp .env.example .env       # point at your HA + a long-lived access token
cp groups.yaml.example groups.yaml
.venv/bin/pytest           # run the test suite
.venv/bin/uvicorn app.main:app --port 8088
```

Design spec and implementation plan live under `docs/superpowers/`.

## Tabletop dashboard

Open `/tablet.html` on the dashboard's existing HTTPS address and use it as
your Android kiosk browser's start page. The clock uses the tablet's local
time. The indoor reading averages the available room temperatures reported
by Home Assistant's Daikin integration. The pool reading uses the configured
pool sensor. Tap either reading for the same sensor history as the original
dashboard. The weather card uses the configured outdoor temperature sensor
and the Met.no integration in Home Assistant. Tap it for the five-day forecast.

Tap the Air conditioning, Blinds or Doors card to open its controls. Doors
use the existing Google sign-in and require a second tap to open or unlock.
For door controls, use a browser that supports the existing Google sign-in.
For screen sleep and automatic launch, use your kiosk browser's settings.
