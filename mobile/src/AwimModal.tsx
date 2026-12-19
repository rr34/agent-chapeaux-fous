import React, { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { ApiError, requestJson } from './api';
import { AwimMeasurements, Button, type AzimuthReading } from './AwimMeasurements';
import { colors } from './theme';
import type { ConnectionSettings } from './types';

type Fields = Record<string, string | number | null>;
type Photo = {
  photoId: number;
  requestId: string;
  cameraReference: { firstFrameId: string; lastFrameId: string };
  measurements: Fields;
  locationId: number | null;
};
type ShootListItem = { slug: string; name: string };
type Shoot = ShootListItem & {
  filenamePrefix: string; filenameSuffix: string; frameDigits: number; defaultBracketSize: number;
  nextLastFrameId: string | null; photos: Photo[];
};
type Capture = {
  requestId: string;
  recordedAtUtc: string;
  firstFrameId?: string;
  lastFrameId: string;
  measurements: Fields;
  locationId?: number;
};
type Pending = { slug: string; capture: Capture };
const blankSetup = { name: '', prefix: '', suffix: '', digits: '4', size: '', clock: '', zone: '' };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const valueOf = (value: unknown) => value === null || value === undefined ? '' : String(value);
const numeric = (value: string) => value.trim() === '' ? null : Number(value);

function rangeText(first: string, last: string) {
  if (!last) return 'Frames';
  return `Frames ${first && first !== last ? `${first}–${last}` : last}`;
}

function Field({ label, value, onChange, keyboardType = 'default', maxLength }: {
  label: string; value: string; onChange: (value: string) => void; keyboardType?: KeyboardTypeOptions; maxLength?: number;
}) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} keyboardType={keyboardType} maxLength={maxLength}
      autoCorrect={false} autoCapitalize="none" style={styles.input} />
  </View>;
}

function AwimCapture({ settings, onClose }: { settings: ConnectionSettings; onClose: () => void }) {
  const [shoots, setShoots] = useState<ShootListItem[]>([]);
  const [townCenters, setTownCenters] = useState<Set<number>>(() => new Set());
  const [shoot, setShoot] = useState<Shoot | null>(null);
  const [setup, setSetup] = useState<typeof blankSetup | null>(null);
  const createSlug = useRef('');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState('');
  const [last, setLast] = useState('');
  const [first, setFirst] = useState('');
  const [site, setSite] = useState('');
  const [point, setPoint] = useState('');
  const [reference, setReference] = useState('');
  const [azimuth, setAzimuth] = useState<AzimuthReading | null>(null);
  const [artifae, setArtifae] = useState('');
  const [coordinates, setCoordinates] = useState<{ Latitude: number; Longitude: number } | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [measurementKey, setMeasurementKey] = useState(0);

  const api = <T,>(path: string, method = 'GET', body?: object) =>
    requestJson<T>(settings, `/api/awim${path}`, body
      ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });

  const openShoot = (next: Shoot) => {
    const recent = next.photos.at(-1)?.measurements;
    setShoot(next);
    setSetup(null);
    setLast(next.nextLastFrameId ?? '');
    setFirst('');
    setSite(valueOf(recent?.SiteName));
    setPoint(valueOf(recent?.PointName));
    setReference(valueOf([...next.photos].reverse().find((photo) => photo.measurements.AzRefObj_OneSideActualAz != null)
      ?.measurements.AzRefObj_OneSideActualAz));
    setAzimuth(null);
    setArtifae('');
    setSaved('');
    setCoordinates(null);
  };

  useEffect(() => {
    let active = true;
    setBusy(true);
    void (async () => {
      if (!requireOptionalNativeModule('ExpoCrypto')) {
        throw new Error('Install a new phone build to record AWIM photos.');
      }
      const Crypto = await import('expo-crypto');
      const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${settings.baseUrl}:${settings.deviceCredential}`);
      const storageKey = `time-v3.awim.pending.${digest}`;
      const encoded = await SecureStore.getItemAsync(storageKey);
      if (!active) return;
      setKey(storageKey);
      if (encoded) setPending(JSON.parse(encoded) as Pending);
      const list = await api<ShootListItem[]>('/shoots');
      if (active) setShoots(list);
      void api<Array<{ locationId: number }>>('/locations').then((locations) => {
        if (active) setTownCenters(new Set(locations.map(({ locationId }) => locationId)));
      }).catch(() => { /* The phone can capture without inheriting a town center. */ });
    })().catch((error) => { if (active) setNotice(message(error)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [settings]);

  const run = async (action: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice('');
    try { await action(); } catch (error) { setNotice(message(error)); }
    finally { working.current = false; setBusy(false); }
  };

  const create = () => void run(async () => {
    if (!setup) return;
    const Crypto = await import('expo-crypto');
    const name = setup.name.trim();
    const frameDigits = Number(setup.digits);
    const defaultBracketSize = numeric(setup.size) ?? 1;
    const CamTimeError = numeric(setup.clock);
    const TZOffset = numeric(setup.zone);
    if (!name || !Number.isInteger(frameDigits) || frameDigits < 1 || frameDigits > 12
      || !Number.isInteger(defaultBracketSize) || defaultBracketSize < 1 || defaultBracketSize > 999
      || (CamTimeError !== null && (!Number.isInteger(CamTimeError) || CamTimeError < -2147483648 || CamTimeError > 2147483647))
      || (TZOffset !== null && (!Number.isFinite(TZOffset) || Math.abs(TZOffset) > 14))) {
      throw new Error('Enter a name, a digit count from 1 to 12, and valid bracket and clock settings.');
    }
    if (!createSlug.current) {
      const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'shoot';
      createSlug.current = `${prefix}-${Crypto.randomUUID().slice(0, 8)}`;
    }
    const slug = createSlug.current;
    const next = await api<Shoot>(`/shoots/${slug}`, 'PUT', {
      name, slug, frameDigits, defaultBracketSize, CamTimeError, TZOffset,
      filenamePrefix: setup.prefix, filenameSuffix: setup.suffix,
    });
    setShoots((items) => items.some((item) => item.slug === slug) ? items : [next, ...items]);
    openShoot(next);
  });

  const send = async (record: Pending) => {
    let photo;
    try {
      photo = await api<Photo>(`/shoots/${record.slug}/photos`, 'POST', record.capture);
    } catch (error) {
      // AWIM validates these requests before writing. Network and service errors retain the exact payload.
      if (error instanceof ApiError && [400, 422].includes(error.status ?? 0)) {
        await SecureStore.deleteItemAsync(key);
        setPending(null);
      }
      throw error;
    }
    const reopened = shoot?.slug === record.slug ? shoot : await api<Shoot>(`/shoots/${record.slug}`);
    await SecureStore.deleteItemAsync(key);
    setPending(null);
    const nextNumber = Number(photo.cameraReference.lastFrameId) + reopened.defaultBracketSize;
    const suggestion = nextNumber < 10 ** reopened.frameDigits ? String(nextNumber).padStart(reopened.frameDigits, '0') : '';
    const photos = reopened.photos.some((item) => item.photoId === photo.photoId) ? reopened.photos : [...reopened.photos, photo];
    setShoot({ ...reopened, photos });
    setSetup(null);
    setSite(valueOf(photo.measurements.SiteName));
    setPoint(valueOf(photo.measurements.PointName));
    if (reopened !== shoot) setReference(valueOf(photo.measurements.AzRefObj_OneSideActualAz));
    setSaved(`Saved ${rangeText(photo.cameraReference.firstFrameId, photo.cameraReference.lastFrameId).toLowerCase()}.`);
    setLast(reopened !== shoot ? reopened.nextLastFrameId ?? '' : suggestion);
    setFirst('');
    setAzimuth(null);
    setArtifae('');
    setCoordinates(null);
    setMeasurementKey((value) => value + 1);
  };

  const recordNow = () => {
    const recordedAtUtc = new Date().toISOString();
    void run(async () => {
      if (pending) return send(pending);
      if (!shoot || !key) return;
      if (!/^\d+$/u.test(last) || last.length > shoot.frameDigits || (first && (!/^\d+$/u.test(first) || first.length > shoot.frameDigits))) {
        throw new Error(`Enter a frame ID with up to ${shoot.frameDigits} digits.`);
      }
      const start = first ? Number(first) : Number(last) - shoot.defaultBracketSize + 1;
      if (start < 0 || start > Number(last)) throw new Error('Enter a valid first frame for this bracket.');
      const altitude = numeric(artifae);
      if (altitude !== null && (!Number.isFinite(altitude) || Math.abs(altitude) > 90)) {
        throw new Error('Artifae must be between −90° and 90°.');
      }
      const centers = new Set(shoot.photos.map((photo) => photo.locationId));
      const locationId = centers.size === 1 ? shoot.photos[0]?.locationId : null;
      const Crypto = await import('expo-crypto');
      const capture: Capture = {
        requestId: Crypto.randomUUID(),
        recordedAtUtc,
        lastFrameId: last,
        ...(first ? { firstFrameId: first } : {}),
        ...(locationId != null && townCenters.has(locationId) ? { locationId } : {}),
        measurements: {
          SiteName: site.trim() || null,
          PointName: point.trim() || null,
          ...azimuth,
          ...(altitude === null ? {} : { Artifae: altitude, ArtSource: 'direct from user' }),
          ...coordinates,
        },
      };
      const attempt = { slug: shoot.slug, capture };
      await SecureStore.setItemAsync(key, JSON.stringify(attempt));
      setPending(attempt);
      await send(attempt);
    });
  };

  const useGps = async () => {
    setGpsBusy(true);
    setNotice('');
    try {
      if (!requireOptionalNativeModule('ExpoLocation')) {
        throw new Error('Install a new phone build to use AWIM GPS.');
      }
      const Location = await import('expo-location');
      const access = await Location.requestForegroundPermissionsAsync();
      if (!access.granted) throw new Error('Allow location access to record GPS coordinates.');
      const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setCoordinates({ Latitude: Number(coords.latitude.toFixed(6)), Longitude: Number(coords.longitude.toFixed(6)) });
    } catch (error) { setNotice(message(error)); }
    finally { setGpsBusy(false); }
  };

  const firstNumber = first ? Number(first) : Number(last) - (shoot?.defaultBracketSize ?? 1) + 1;
  const width = shoot?.frameDigits ?? 1;
  const firstShown = last && Number.isInteger(firstNumber) && firstNumber >= 0 && firstNumber <= Number(last) ? String(firstNumber).padStart(width, '0') : '';
  const updateSetup = (field: keyof typeof blankSetup) => (value: string) => setSetup((current) => current && { ...current, [field]: value });
  const previewDigits = Math.min(12, Math.max(1, Number(setup?.digits) || 1));
  const pendingFirst = pending?.capture.firstFrameId ?? (shoot && pending
    ? String(Number(pending.capture.lastFrameId) - shoot.defaultBracketSize + 1).padStart(width, '0') : '');
  return <SafeAreaView style={styles.page}>
    <View style={styles.header}><Text style={styles.title}>AWIM</Text><Button title="Close" disabled={busy} onPress={onClose} /></View>
    <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
      {!!notice && <Text accessibilityRole="alert" style={styles.error}>{notice}</Text>}
      {pending ? <>
        <Text style={styles.heading}>{rangeText(pendingFirst, pending.capture.lastFrameId.padStart(width, '0'))}</Text>
        <Text style={styles.hint}>Waiting for confirmation from AWIM. Retry this capture before recording another.</Text>
        <Button title={busy ? 'Saving…' : 'Retry save'} primary disabled={busy || !key} onPress={recordNow} />
      </> : setup ? <>
        <Text style={styles.heading}>New shoot</Text>
        <Field label="Shoot name" value={setup.name} onChange={updateSetup('name')} maxLength={256} />
        <Field label="Filename prefix" value={setup.prefix} onChange={updateSetup('prefix')} maxLength={100} />
        <Field label="Frame digits" value={setup.digits} onChange={updateSetup('digits')} keyboardType="number-pad" maxLength={2} />
        <Field label="Filename suffix" value={setup.suffix} onChange={updateSetup('suffix')} maxLength={100} />
        <Text style={styles.hint}>Filename preview · {setup.prefix}{'1'.padStart(previewDigits, '0')}{setup.suffix}</Text>
        <Field label="Bracket size (optional, defaults to 1)" value={setup.size} onChange={updateSetup('size')} keyboardType="number-pad" maxLength={3} />
        <Field label="Camera time error (seconds)" value={setup.clock} onChange={updateSetup('clock')} keyboardType="numbers-and-punctuation" />
        <Field label="UTC offset (hours)" value={setup.zone} onChange={updateSetup('zone')} keyboardType="numbers-and-punctuation" />
        <Button title="Start shoot" primary disabled={busy} onPress={create} />
        <Button title="Back to shoots" disabled={busy} onPress={() => setSetup(null)} />
      </> : shoot ? <>
        <Text style={styles.hint}>{shoot.name}</Text>
        <Text style={styles.heading}>{rangeText(firstShown, last ? last.padStart(width, '0') : '')}</Text>
        {!!saved && <Text style={styles.success}>{saved}</Text>}
        <Field label="Last frame" value={last} onChange={setLast} keyboardType="number-pad" maxLength={width} />
        <Field label="First frame override" value={first} onChange={setFirst} keyboardType="number-pad" maxLength={width} />
        <Field label="Site name" value={site} onChange={setSite} maxLength={100} />
        <Field label="Point name" value={point} onChange={setPoint} maxLength={100} />
        <AwimMeasurements key={measurementKey} reference={reference} setReference={setReference} azimuth={azimuth}
          setAzimuth={setAzimuth} artifae={artifae} setArtifae={setArtifae} />
        <Button title={gpsBusy ? 'Getting coordinates…' : 'Use phone GPS'} disabled={gpsBusy || busy} onPress={() => void useGps()} />
        {coordinates && <View style={styles.field}><Text style={styles.hint}>{coordinates.Latitude}, {coordinates.Longitude}</Text>
          <Button title="Clear coordinates" onPress={() => setCoordinates(null)} /></View>}
        <Button title={busy ? 'Saving…' : 'Record photo'} primary disabled={busy || gpsBusy || !last} onPress={recordNow} />
        <Button title="Back to shoots" disabled={busy || gpsBusy} onPress={() => { setShoot(null); setNotice(''); }} />
      </> : <>
        <Button title="New shoot" primary disabled={busy || !key} onPress={() => { createSlug.current = ''; setSetup(blankSetup); setNotice(''); }} />
        {shoots.map((item) => <Button key={item.slug} title={item.name} disabled={busy}
          onPress={() => void run(async () => openShoot(await api<Shoot>(`/shoots/${item.slug}`)))} />)}
        {!shoots.length && busy && <Text style={styles.hint}>Loading shoots…</Text>}
        {!!notice && !!key && <Button title="Reload shoots" disabled={busy} onPress={() => void run(async () => setShoots(await api('/shoots')))} />}
      </>}
    </ScrollView>
  </SafeAreaView>;
}

export function AwimModal({ settings, onClose }: { settings: ConnectionSettings; onClose: () => void }) {
  return <Modal animationType="slide" onRequestClose={onClose}><AwimCapture settings={settings} onClose={onClose} /></Modal>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderColor: colors.border },
  title: { color: colors.ink, fontSize: 24, fontWeight: '800' },
  form: { padding: 16, gap: 14 },
  heading: { color: colors.ink, fontSize: 29, fontWeight: '800', fontVariant: ['tabular-nums'] },
  field: { gap: 5 },
  label: { color: colors.ink, fontWeight: '600' },
  input: { color: colors.ink, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 45 },
  hint: { color: colors.muted },
  error: { color: colors.error },
  success: { color: colors.success },
});
