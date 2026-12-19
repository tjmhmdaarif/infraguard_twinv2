import test from 'node:test';
import assert from 'node:assert/strict';
import { Esp32FrameAssembler } from '../src/lib/webSerialEsp32';
import {
  parseEsp32Line,
  calibrateSensorValue,
  signAckToken,
  verifyAckToken,
  selectAssignedRecipient,
  isValidEmailAddress,
  isValidOutboundWebhookUrl,
  getRetryBackoffMs,
  isQueuedRetryReady,
} from '../server/pipeline';
import { isSameOriginRequest } from '../server/notificationAuthGuard';
import {
  BASE_STATION_NODE_ID,
  clearPendingMeshTimers,
  computeElectionScore,
  computeHopPath,
  computePacketChecksum,
  electSubstituteMaster,
  estimateLoRaAirtimeMs,
  sendTestMeshPacket,
  setBaseStationStatus,
  setSubstituteMasterOverride,
  verifyPacketChecksum,
  verifyStoredMeshPacket,
} from '../server/meshNetwork';
import type { RoutingSettings } from '../src/types/infraguard';

function makeSettings(overrides: Partial<RoutingSettings> = {}): RoutingSettings {
  return {
    dry_run: true,
    gmail_recipients: ['ops1@example.com', 'ops2@example.com', 'ops3@example.com'],
    gmail_cc: [],
    telegram_enabled: false,
    telegram_bot_token: '',
    telegram_chat_id: '',
    whatsapp_enabled: false,
    whatsapp_webhook_url: '',
    whatsapp_bearer: '',
    sla_critical_minutes: 5,
    sla_warning_minutes: 15,
    escalation_email: 'lead@example.com',
    digest_batch_minutes: 10,
    dedupe_window_minutes: 10,
    rain_adc_inverted: true,
    mqtt_broker_url: '',
    mqtt_topic: '',
    mqtt_enabled: false,
    updated_at: new Date().toISOString(),
    ...overrides,
  } as RoutingSettings;
}

test('Esp32FrameAssembler passes through compact single-line frames', () => {
  const packets: string[] = [];
  const assembler = new Esp32FrameAssembler((p) => packets.push(p), 30);
  const line = 'TEMP:27.9,HUM:77.6,RAIN:1023,AX:0.10,AY:-0.05,AZ:0.22';
  assembler.processLine(line);
  assert.deepEqual(packets, [line]);
  assembler.reset();
});

test('Esp32FrameAssembler accumulates multiline frames and flushes on AZ', () => {
  const packets: string[] = [];
  const assembler = new Esp32FrameAssembler((p) => packets.push(p), 200);
  assembler.processLine('BOOT: ready');
  assembler.processLine('TEMP: 28.5');
  assembler.processLine('HUMIDITY: 72.1');
  assembler.processLine('RAIN: 850');
  assembler.processLine('AX: 0.12');
  assembler.processLine('AY: NaN'); // ignored
  assert.equal(packets.length, 0);
  assembler.processLine('AZ: 0.44');
  assert.deepEqual(packets, ['TEMP:28.5,HUM:72.1,RAIN:850,AX:0.12,AY:0,AZ:0.44']);
  assembler.reset();
});

test('Esp32FrameAssembler flushes on ALARM and when a new TEMP cycle starts', () => {
  const packets: string[] = [];
  const assembler = new Esp32FrameAssembler((p) => packets.push(p), 500);

  assembler.processLine('TEMP: 25');
  assembler.processLine('HUM: 60');
  assembler.processLine('RAIN: 1000');
  assembler.processLine('ALARM: NORMAL');
  assert.equal(packets.length, 1);
  assert.equal(packets[0], 'TEMP:25,HUM:60,RAIN:1000,AX:0,AY:0,AZ:0');

  assembler.processLine('TEMPERATURE: 26.2');
  assembler.processLine('HUM: 61.5');
  assembler.processLine('RAIN: 900');
  assert.equal(packets.length, 1);
  assembler.processLine('TEMP: 26.9'); // triggers premature flush of prior cycle
  assert.equal(packets.length, 2);
  assert.equal(packets[1], 'TEMP:26.2,HUM:61.5,RAIN:900,AX:0,AY:0,AZ:0');
  assembler.reset();
});

test('Esp32FrameAssembler flushes partial core packet after debounce window', async () => {
  const packets: string[] = [];
  const assembler = new Esp32FrameAssembler((p) => packets.push(p), 25);
  assembler.processLine('TEMP: 30');
  assembler.processLine('HUM: 65');
  assembler.processLine('RAIN: 512');
  assert.equal(packets.length, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(packets, ['TEMP:30,HUM:65,RAIN:512,AX:0,AY:0,AZ:0']);
  assembler.reset();
});

test('parseEsp32Line parses single-line, multiline CRLF, alarm text, and skips empties', () => {
  const single = parseEsp32Line('TEMP:27.9,HUM:77.6,RAIN:1023,ALARM:NORMAL,EMPTY:');
  assert.deepEqual(single, { TEMP: 27.9, HUM: 77.6, RAIN: 1023, ALARM: 'NORMAL' });

  const multi = parseEsp32Line('temp: 21.5\r\nrain: 0\nax: -1.25\nignored-no-colon');
  assert.deepEqual(multi, { TEMP: 21.5, RAIN: 0, AX: -1.25 });
});

test('calibrateSensorValue handles inverted/non-inverted RAIN ADC, bounds, NaN, and abs axes', () => {
  const inv = makeSettings({ rain_adc_inverted: true });
  const nonInv = makeSettings({ rain_adc_inverted: false });

  assert.equal(calibrateSensorValue('SEN-03', 1023, inv).calibrated, 0);
  assert.equal(calibrateSensorValue('SEN-03', 1023, inv).status, 'NORMAL');
  assert.equal(calibrateSensorValue('SEN-03', 0, inv).calibrated, 100);
  assert.equal(calibrateSensorValue('SEN-03', 0, inv).status, 'CRITICAL');

  assert.equal(calibrateSensorValue('SEN-03', 1023, nonInv).calibrated, 100);
  assert.equal(calibrateSensorValue('SEN-03', 0, nonInv).calibrated, 0);

  assert.equal(calibrateSensorValue('SEN-03', -1, inv).status, 'STALE');
  assert.equal(calibrateSensorValue('SEN-03', 1099, inv).status, 'STALE');
  assert.equal(calibrateSensorValue('SEN-01', Number.NaN, inv).status, 'STALE');

  assert.equal(calibrateSensorValue('SEN-01', 28, inv).status, 'NORMAL');
  assert.equal(calibrateSensorValue('SEN-01', 42, inv).status, 'WARNING');
  assert.equal(calibrateSensorValue('SEN-01', 50, inv).status, 'CRITICAL');

  // SEN-04 uses absolute value for warn (1.8) and crit (3.5)
  assert.equal(calibrateSensorValue('SEN-04', -0.4, inv).status, 'NORMAL');
  assert.equal(calibrateSensorValue('SEN-04', -2.1, inv).status, 'WARNING');
  assert.equal(calibrateSensorValue('SEN-04', -3.9, inv).status, 'CRITICAL');
});

test('signAckToken and verifyAckToken validate roundtrip and reject tampering', () => {
  const token = signAckToken('ALT-12345-67');
  const verified = verifyAckToken(token);
  assert.deepEqual(verified, { valid: true, alert_id: 'ALT-12345-67' });

  const [payload, sig] = token.split('.');
  const flippedSig = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  assert.equal(verifyAckToken(`${payload}.${flippedSig}`).valid, false);

  const tamperedPayload = Buffer.from(
    JSON.stringify({ alert_id: 'ALT-99999-99', exp: Date.now() + 60_000 })
  ).toString('base64url');
  assert.equal(verifyAckToken(`${tamperedPayload}.${sig}`).valid, false);

  assert.equal(verifyAckToken('not-a-valid-token').valid, false);
  assert.equal(verifyAckToken('a.b.c').valid, false);
});

test('selectAssignedRecipient is deterministic and ignores blank slots', () => {
  const list = ['a@example.com', '  ', 'b@example.com', ''];
  const first = selectAssignedRecipient('ALT-42', list);
  const second = selectAssignedRecipient('ALT-42', list);
  assert.equal(first, second);
  assert.ok(first === 'a@example.com' || first === 'b@example.com');

  assert.equal(selectAssignedRecipient('ALT-42', ['  only@example.com  ']), 'only@example.com');
  assert.equal(selectAssignedRecipient('ALT-42', ['', '   ']), null);
});

test('isValidEmailAddress validates standard addresses and rejects injection/invalid strings', () => {
  assert.equal(isValidEmailAddress('23ec066@drngpit.ac.in'), true);
  assert.equal(isValidEmailAddress('bad'), false);
  assert.equal(isValidEmailAddress('a@b'), false);
  assert.equal(isValidEmailAddress('user@example.com\r\nBcc:evil@example.com'), false);
  assert.equal(isValidEmailAddress('<script>@example.com'), false);
});

test('isValidOutboundWebhookUrl blocks loopback/private/link-local/non-http and allows public https', () => {
  const blocked = [
    'http://localhost/hook',
    'http://127.0.0.1:8080/hook',
    'http://[::1]/hook',
    'http://0.0.0.0/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.5/hook',
    'http://172.16.0.1/hook',
    'http://172.31.255.254/hook',
    'http://192.168.1.10/hook',
    'http://[fe80::1]/hook',
    'http://[fd12:3456::1]/hook',
    'ftp://hooks.example.com/file',
    'not-a-url',
  ];
  for (const url of blocked) {
    assert.equal(isValidOutboundWebhookUrl(url), false, `Expected blocked: ${url}`);
  }

  assert.equal(isValidOutboundWebhookUrl('https://hooks.example.com/alert'), true);
  assert.equal(isValidOutboundWebhookUrl('https://fdic.gov/webhook'), true);
  assert.equal(isValidOutboundWebhookUrl('https://172.32.0.1/hook'), true);
});

test('getRetryBackoffMs and isQueuedRetryReady follow 30s/120s/600s/1800s backoff schedule', () => {
  assert.equal(getRetryBackoffMs(0), 30_000);
  assert.equal(getRetryBackoffMs(1), 30_000);
  assert.equal(getRetryBackoffMs(2), 120_000);
  assert.equal(getRetryBackoffMs(3), 600_000);
  assert.equal(getRetryBackoffMs(4), 1_800_000);
  assert.equal(getRetryBackoffMs(10), 1_800_000);

  const now = Date.parse('2026-12-18T12:00:00.000Z');
  assert.equal(isQueuedRetryReady('2026-12-18T11:59:45.000Z', 1, now), false);
  assert.equal(isQueuedRetryReady('2026-12-18T11:59:30.000Z', 1, now), true);
  assert.equal(isQueuedRetryReady('2026-12-18T11:58:30.000Z', 2, now), false);
  assert.equal(isQueuedRetryReady('2026-12-18T11:58:00.000Z', 2, now), true);
  assert.equal(isQueuedRetryReady('invalid-timestamp', 2, now), true);
});

test('isSameOriginRequest enforces host match and blocks cross-site requests', () => {
  assert.equal(
    isSameOriginRequest({ headers: { origin: 'http://localhost:3000', host: 'localhost:3000' } }),
    true
  );
  assert.equal(
    isSameOriginRequest({
      headers: {
        origin: 'https://infraguard-twin.onrender.com',
        'x-forwarded-host': 'infraguard-twin.onrender.com, proxy.internal',
        host: '127.0.0.1:3000',
      },
    }),
    true
  );
  assert.equal(
    isSameOriginRequest({ headers: { origin: 'https://evil.example', host: 'localhost:3000' } }),
    false
  );
  assert.equal(
    isSameOriginRequest({
      headers: {
        'sec-fetch-site': 'cross-site',
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
    }),
    false
  );
  assert.equal(isSameOriginRequest({ headers: { host: 'localhost:3000' } }), true);
});

test('computeElectionScore weights 60% signal and 40% battery and clamps bounds', () => {
  assert.equal(computeElectionScore(-60, 13, 100), 100);
  assert.equal(computeElectionScore(-125, -15, 0), 0);
  assert.equal(computeElectionScore(-10, 40, 150), 100);
  assert.equal(computeElectionScore(-200, -40, -10), 0);
  const strongSignal = computeElectionScore(-72, 10, 70);
  const highBattery = computeElectionScore(-110, -8, 100);
  assert.ok(strongSignal > highBattery, `expected ${strongSignal} > ${highBattery}`);
});

test('electSubstituteMaster picks highest score, ties by node ID, and honors manual pick', () => {
  const nodes = [
    { node_id: BASE_STATION_NODE_ID, is_base_station: true, online: true, election_score: 99, rssi_dbm: -50, snr_db: 12, battery_pct: 100 },
    { node_id: 'NODE-Z2', is_base_station: false, online: true, election_score: 84.5, rssi_dbm: -78, snr_db: 8, battery_pct: 86 },
    { node_id: 'NODE-Z1', is_base_station: false, online: true, election_score: 84.5, rssi_dbm: -78, snr_db: 8, battery_pct: 86 },
    { node_id: 'NODE-Z5', is_base_station: false, online: true, election_score: 91.2, rssi_dbm: -68, snr_db: 11, battery_pct: 94 },
    { node_id: 'NODE-Z6', is_base_station: false, online: false, election_score: 95.0, rssi_dbm: -64, snr_db: 12, battery_pct: 98 },
  ];

  const auto = electSubstituteMaster(nodes, null, 'AUTO');
  assert.equal(auto.winnerId, 'NODE-Z5');
  assert.equal(auto.reason, 'AUTO');

  const tie = electSubstituteMaster(nodes.filter((n) => n.node_id !== 'NODE-Z5'), null, 'AUTO');
  assert.equal(tie.winnerId, 'NODE-Z1');

  const manual = electSubstituteMaster(nodes, 'NODE-Z2', 'MANUAL');
  assert.equal(manual.winnerId, 'NODE-Z2');
  assert.equal(manual.reason, 'MANUAL');

  const manualOffline = electSubstituteMaster(nodes, 'NODE-Z6', 'MANUAL');
  assert.equal(manualOffline.winnerId, 'NODE-Z5');
  assert.equal(manualOffline.reason, 'AUTO');
});

test('computePacketChecksum and verifyPacketChecksum validate SHA-256 and reject tampering', () => {
  const payload = JSON.stringify({ bridge_id: 'BRG-RAIL-03', sensor_id: 'SEN-01', value: 28.4 });
  const digest = computePacketChecksum(payload);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(verifyPacketChecksum(payload, digest), true);
  assert.equal(verifyPacketChecksum(payload.replace('28.4', '28.5'), digest), false);
  assert.equal(verifyPacketChecksum(payload, 'not-hex'), false);
  assert.equal(verifyPacketChecksum(payload, ''), false);
});

test('estimateLoRaAirtimeMs increases monotonically with spreading factor SF7..SF12', () => {
  const times = [7, 8, 9, 10, 11, 12].map((sf) => estimateLoRaAirtimeMs(sf, 24));
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] > times[i - 1], `SF${7 + i} (${times[i]}) should exceed SF${6 + i} (${times[i - 1]})`);
  }
  assert.equal(estimateLoRaAirtimeMs(5, 24), times[0]);
  assert.equal(estimateLoRaAirtimeMs(15, 24), times[5]);
});

test('computeHopPath routes directly when close/strong and relays via intermediate node when far/weak', () => {
  const nodes = [
    { node_id: 'NODE-Z1', online: true, position_3d: [-14, 2, 0] as [number, number, number], rssi_dbm: -80, is_base_station: false },
    { node_id: 'NODE-Z3', online: true, position_3d: [0, 3, 0] as [number, number, number], rssi_dbm: -78, is_base_station: false },
    { node_id: 'NODE-Z5', online: true, position_3d: [12, 2, 0] as [number, number, number], rssi_dbm: -70, is_base_station: false },
    { node_id: BASE_STATION_NODE_ID, online: true, position_3d: [21.5, 0, -8.5] as [number, number, number], rssi_dbm: -45, is_base_station: true },
  ];

  assert.deepEqual(computeHopPath('NODE-Z5', BASE_STATION_NODE_ID, nodes), ['NODE-Z5', BASE_STATION_NODE_ID]);
  assert.deepEqual(computeHopPath('NODE-Z1', BASE_STATION_NODE_ID, nodes), ['NODE-Z1', 'NODE-Z5', BASE_STATION_NODE_ID]);
  assert.deepEqual(computeHopPath('NODE-Z1', 'NODE-Z5', nodes), ['NODE-Z1', 'NODE-Z3', 'NODE-Z5']);
  assert.deepEqual(computeHopPath('NODE-Z5', 'NODE-Z5', nodes), ['NODE-Z5']);
});

test('mesh failover buffers packets at substitute master, verifies SHA-256, and flushes on reconnect', () => {
  const bridgeId = 'BRG-RAIL-03';
  try {
    setSubstituteMasterOverride(bridgeId, null, 'test');
    const down = setBaseStationStatus(bridgeId, false, { cause: 'BASE_POWER_LOSS', actor: 'test' });
    assert.equal(down.state.mode, 'FAILOVER');
    assert.equal(down.state.base_station_online, false);
    assert.notEqual(down.state.active_master_id, BASE_STATION_NODE_ID);

    const emitted = sendTestMeshPacket(bridgeId, { nodeId: 'NODE-Z1', sensorId: 'SEN-01' });
    assert.equal(emitted.packet.delivery_status, 'BUFFERED');
    assert.ok(emitted.snapshot.state.buffered_count >= 1);

    const verified = verifyStoredMeshPacket(emitted.packet.packet_id);
    assert.equal(verified.ok, true);
    assert.equal(verified.checksum_valid, true);

    const recovered = setBaseStationStatus(bridgeId, true, { actor: 'test', immediateFlush: true });
    assert.equal(recovered.state.mode, 'NORMAL');
    assert.equal(recovered.state.active_master_id, BASE_STATION_NODE_ID);
    assert.equal(recovered.state.buffered_count, 0);
  } finally {
    setSubstituteMasterOverride(bridgeId, null, 'test');
    setBaseStationStatus(bridgeId, true, { actor: 'test', immediateFlush: true });
    clearPendingMeshTimers();
  }
});
