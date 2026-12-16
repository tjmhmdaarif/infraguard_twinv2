# Hardware integration readiness

This project is prepared for a later ESP32/STM32 → LoRa gateway → MQTT connection. No hardware broker is configured or connected by this change.

## Connection contract

- Broker URL: `MQTT_BROKER_URL` or the dashboard routing setting
- Topic: `MQTT_TOPIC` or `infraguard/sensors`
- Supported transports: `mqtt://`, `mqtts://`, `ws://`, `wss://`
- Optional credentials: `MQTT_USERNAME`, `MQTT_PASSWORD` in the Render secret manager only
- Consumer source mode: `HARDWARE_MQTT`
- Server-side ingestion: `server/mqttBridge.ts` → `runIngestionPipeline()`
- Dashboard stream: existing `/api/bootstrap`, `/api/telemetry`, SSE `/api/stream`

## Payloads

JSON is preferred:

```json
{
  "bridge_id": "BRG-GODAVARI-01",
  "zone_id": "Z3-MIDSPAN",
  "sensor_id": "SEN-06",
  "metric_name": "accel_z",
  "raw_value": 0.42,
  "timestamp": "2026-12-16T15:30:00.000Z",
  "device_id": "gw-01",
  "sequence": 1234,
  "battery_pct": 91,
  "rssi": -68
}
```

The existing compact line parser also accepts comma/newline-separated key-value packets, for example:

```text
BRIDGE_ID:BRG-GODAVARI-01,SENSOR_ID:SEN-06,AZ:0.42,TIMESTAMP:2026-12-16T15:30:00.000Z
```

The registered sensor mapping remains the source of truth for metric names, units, zones, thresholds, and calibration. Hardware packets must use registered `sensor_id` values; do not invent dashboard IDs in firmware.

## Commissioning checklist

1. Provision a TLS-capable MQTT broker and create a device/gateway credential.
2. Configure `MQTT_BROKER_URL`, `MQTT_TOPIC`, `MQTT_USERNAME`, and `MQTT_PASSWORD` in Render; never commit them.
3. Publish one known-good test packet with a unique sequence number.
4. Use `/api/connections/status` to verify MQTT connection and last-message time.
5. Confirm `/api/telemetry?source_mode=HARDWARE_MQTT` contains the packet and the dashboard shows the same reading.
6. Verify duplicate handling, invalid sensor rejection, stale timestamps, reconnect behavior, and alert generation before enabling continuous hardware traffic.
7. Keep simulation/demo streams separate; production ML training must filter to `HARDWARE_MQTT` (and future calibrated hardware-derived modes) only.

## Safety defaults

- The broker URL is empty by default, so no external MQTT socket is opened.
- MQTT credentials are read only from environment variables and are never returned by status endpoints.
- Existing deterministic calibration and alert fallbacks remain active if AI or the broker is unavailable.
- Neon persistence currently mirrors the SQLite compatibility store. Native Postgres route-by-route reads/writes remain a separately gated migration; do not remove SQLite until that gate passes.
