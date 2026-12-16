import mqtt, { type MqttClient } from 'mqtt';
import { getRoutingSettings } from './db.ts';
import { runIngestionPipeline } from './pipeline.ts';

let client: MqttClient | null = null;
let connectedState = false;
let lastBrokerUrl = '';
let lastTopic = 'infraguard/sensors';
let lastMessageAt: string | null = null;
let lastError: string | null = null;

export function getMqttStatus() {
  return {
    connected: connectedState,
    broker_url: lastBrokerUrl,
    topic: lastTopic,
    last_message_at: lastMessageAt,
    last_error: lastError,
  };
}

export function connectMqttBridge(brokerUrl?: string, topic?: string) {
  const settings = getRoutingSettings();
  const targetUrl = (brokerUrl ?? settings.mqtt_broker_url ?? '').trim();
  const targetTopic = (topic ?? settings.mqtt_topic ?? 'infraguard/sensors').trim() || 'infraguard/sensors';

  if (client) {
    try {
      client.end(true);
    } catch {
      // ignore
    }
    client = null;
    connectedState = false;
  }

  lastBrokerUrl = targetUrl;
  lastTopic = targetTopic;
  lastError = null;

  if (!targetUrl) {
    return getMqttStatus();
  }

  if (!/^(mqtt|mqtts|ws|wss):\/\//i.test(targetUrl)) {
    lastError = 'Broker URL must start with mqtt://, mqtts://, ws://, or wss://';
    return getMqttStatus();
  }

  try {
    const username = process.env.MQTT_USERNAME?.trim();
    const password = process.env.MQTT_PASSWORD;
    client = mqtt.connect(targetUrl, {
      connectTimeout: 5000,
      reconnectPeriod: 10000,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    });

    client.on('connect', () => {
      connectedState = true;
      lastError = null;
      client?.subscribe(targetTopic, (err) => {
        if (err) lastError = err.message;
      });
    });

    client.on('message', async (_topic, payload) => {
      lastMessageAt = new Date().toISOString();
      const text = payload.toString('utf-8').trim();
      try {
        if (text.startsWith('{')) {
          const json = JSON.parse(text);
          await runIngestionPipeline({
            ...json,
            source_mode: 'HARDWARE_MQTT',
            useAi: false,
          });
        } else {
          await runIngestionPipeline({
            raw_line: text,
            source_mode: 'HARDWARE_MQTT',
            useAi: false,
          });
        }
      } catch (err: any) {
        lastError = err?.message || 'Failed to parse MQTT packet';
      }
    });

    client.on('error', (err) => {
      connectedState = false;
      lastError = err.message;
    });

    client.on('close', () => {
      connectedState = false;
    });
  } catch (err: any) {
    lastError = err?.message || 'Unable to connect to MQTT broker';
    connectedState = false;
  }

  return getMqttStatus();
}
