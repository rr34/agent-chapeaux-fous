import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { ApiError, requestJson } from './api';
import { AwimCompassRose } from './AwimCompassRose';
import {
  AwimMeasurements, Button, azimuthSources, parseReferenceOffset, parseReferencePoint, referenceMeasurements,
  type AzimuthReading, type AzimuthSource, type ReferenceShape, type StartingAzimuth,
} from './AwimMeasurements';
import { colors } from './theme';
import type { ConnectionSettings } from './types';

type Fields = Record<string, string | number | null>;
type FilenameFormat = { filenamePrefix: string; filenameSuffix: string; frameDigits: number };
type Photo = {
  photoId: number;
  requestId: string;
  cameraReference: { firstFrameId: string; lastFrameId: string; filenameFormat?: FilenameFormat };
  measurements: Fields;
  locationId: number | null;
};
type ShootListItem = { slug: string; name: string };
type ShootSettings = FilenameFormat & {
  name: string;
  defaultBracketSize: number; CamTimeError: number | null; TZOffset: number | null;
};
type Shoot = ShootListItem & Omit<ShootSettings, 'TZOffset'> & {
  TZOffset: number | string | null;
  photos: Photo[];
};
type Capture = {
  requestId: string;
  recordedAtUtc: string;
  firstFrameId?: string;
  lastFrameId: string;
  bracketSize?: number;
  measurements: Fields;
  locationId?: number;
  azimuthReading?: AzimuthReading;
};
type Pending = { slug: string; frameDigits?: number; filename?: string; capture: Capture };
const blankSetup = { name: '', prefix: '', suffix: '', digits: '4', size: '', clock: '', zone: '' };
type ShootDraft = typeof blankSetup;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const valueOf = (value: unknown) => value === null || value === undefined ? '' : String(value);
const numeric = (value: string) => value.trim() === '' ? null : Number(value);
const bracketKey = (key: string, slug: string) => `${key}.bracket.${slug}`;
const artifaeSignKey = 'time-v3.awim.reverse-artifae';

function lastReference(photos: Photo[]) {
  return [...photos].reverse().find(({ measurements }) =>
    measurements.AzRefObj_OneSideActualAz != null || measurements.AzSource === 'pivot_from_ref_obj'
    || measurements.AzSource === 'offset from reference object')?.measurements;
}

function referencePointText(latitude: Fields[string] | undefined, longitude: Fields[string] | undefined) {
  return latitude == null || longitude == null ? '' : `${latitude}, ${longitude}`;
}

function savedAngle(value: Fields[string] | undefined) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}

function savedStartingAzimuth(fields: Fields): StartingAzimuth | null {
  const snapped = savedAngle(fields.AzRefObj_SnappedAz);
  if (snapped !== null) return { bearing: snapped, deferred: false };
  const guessed = savedAngle(fields.AzRefObj_GuessAz);
  return guessed === null ? null : { bearing: guessed, deferred: true };
}

function lastStartingAzimuthInShoot(photos: Photo[], referenceName: Fields[string] | undefined) {
  for (let index = photos.length - 1; index >= 0; index -= 1) {
    const fields = photos[index]?.measurements;
    if (fields && (fields.AzRefObj_Name ?? null) === (referenceName ?? null)) {
      const starting = savedStartingAzimuth(fields);
      if (starting !== null) return starting;
    }
  }
  return null;
}

function shootValues(draft: ShootDraft): ShootSettings {
  const name = draft.name.trim();
  const frameDigits = Number(draft.digits);
  const defaultBracketSize = numeric(draft.size) ?? 1;
  const CamTimeError = numeric(draft.clock);
  const TZOffset = numeric(draft.zone);
  if (!name || !Number.isInteger(frameDigits) || frameDigits < 1 || frameDigits > 12
    || !Number.isInteger(defaultBracketSize) || defaultBracketSize < 1 || defaultBracketSize > 999
    || (CamTimeError !== null && (!Number.isInteger(CamTimeError) || CamTimeError < -2147483648 || CamTimeError > 2147483647))
    || (TZOffset !== null && (!Number.isFinite(TZOffset) || Math.abs(TZOffset) > 14))) {
    throw new Error('Enter a name, a digit count from 1 to 12, and valid bracket and clock settings.');
  }
  const filenamePrefix = draft.prefix.trim();
  const filenameSuffix = draft.suffix.trim();
  if (/[\\/]/u.test(filenamePrefix + filenameSuffix)) throw new Error('Use a filename prefix and suffix without slashes.');
  return { name, filenamePrefix, filenameSuffix, frameDigits, defaultBracketSize, CamTimeError, TZOffset };
}

function shootDraft(shoot: Shoot, bracketSize = shoot.defaultBracketSize): ShootDraft {
  return {
    name: shoot.name, prefix: shoot.filenamePrefix, suffix: shoot.filenameSuffix,
    digits: String(shoot.frameDigits), size: String(bracketSize),
    clock: valueOf(shoot.CamTimeError), zone: valueOf(shoot.TZOffset),
  };
}

function nextFrame(shoot: Shoot, bracketSize: number) {
  const previous = shoot.photos.at(-1)?.cameraReference.lastFrameId;
  if (previous === undefined) return '';
  const next = Number(previous) + bracketSize;
  return next < 10 ** shoot.frameDigits ? String(next).padStart(shoot.frameDigits, '0') : '';
}

function rangeText(first: string, last: string) {
  if (!last) return 'Frames';
  return `Frames ${first && first !== last ? `${first}–${last}` : last}`;
}

function cameraFilename(format: FilenameFormat, frame: string) {
  return `${format.filenamePrefix}${frame.padStart(format.frameDigits, '0')}${format.filenameSuffix}`;
}

async function phoneCoordinates() {
  if (!requireOptionalNativeModule('ExpoLocation')) {
    throw new Error('Install a new phone build to use AWIM GPS.');
  }
  const Location = await import('expo-location');
  const access = await Location.requestForegroundPermissionsAsync();
  if (!access.granted) throw new Error('Allow location access to record GPS coordinates.');
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const { coords } = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('The phone could not get a GPS fix in time.')), 20000);
      }),
    ]);
    return { Latitude: Number(coords.latitude.toFixed(6)), Longitude: Number(coords.longitude.toFixed(6)) };
  } finally {
    clearTimeout(timeout);
  }
}

function Field({ label, value, onChange, keyboardType = 'default', maxLength }: {
  label: string; value: string; onChange: (value: string) => void; keyboardType?: KeyboardTypeOptions; maxLength?: number;
}) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} keyboardType={keyboardType} maxLength={maxLength}
      autoCorrect={false} autoCapitalize="none" style={styles.input} />
  </View>;
}

function SavedMeasurements({ fields }: { fields: Fields }) {
  const degrees = (value: Fields[string] | undefined) => value == null ? '' : `${value}°`;
  const source = valueOf(fields.AzSource);
  const azimuth = savedAngle(fields.Azimuth);
  const starting = savedStartingAzimuth(fields);
  const before = savedAngle(fields.RefTripod_BeforePivot);
  const after = savedAngle(fields.RefTripod_AfterPivot);
  const direction = fields.RefTripodDirectionPivoted;
  const pivot = before !== null && after !== null && (direction === 'left' || direction === 'right')
    ? Math.round(Math.abs(after - before) * 100) / 100 * (direction === 'left' ? -1 : 1) : null;
  const deferred = azimuth === null && starting?.deferred === true && pivot !== null;
  const heading = deferred ? Math.round((((starting.bearing + pivot) % 360 + 360) % 360) * 100) / 100 : azimuth;
  const startingBearing = pivot !== null && (deferred || starting?.deferred === false) ? starting?.bearing : null;
  const entries = [
    ['Site name', fields.SiteName],
    ['Point name', fields.PointName],
    ['Azimuth source', azimuthSources[source as AzimuthSource] ?? source],
    ['Reference object', fields.AzRefObj_Name],
    ['Shape', fields.AzRefObj_Shape],
    ['Offset', degrees(fields.AzRefObj_OneSideActualAz)],
    ['Lat, Long 1', referencePointText(fields.AzRefObj_Pt1Latitude, fields.AzRefObj_Pt1Longitude)],
    ['Lat, Long 2', referencePointText(fields.AzRefObj_Pt2Latitude, fields.AzRefObj_Pt2Longitude)],
    ['Artifae', degrees(fields.Artifae)],
    ['Photo coordinates', referencePointText(fields.Latitude, fields.Longitude)],
  ];
  return <View style={styles.savedMeasurements}>
    {heading !== null && <AwimCompassRose heading={heading} startingBearing={startingBearing}
      pivot={pivot ?? 0} deferred={deferred} />}
    {entries.map(([label, value]) => value == null || value === '' ? null : <View key={label} style={styles.savedMeasurement}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.hint}>{value}</Text>
    </View>)}
  </View>;
}

function AwimCapture({ settings, onClose }: { settings: ConnectionSettings; onClose: () => void }) {
  const [shoots, setShoots] = useState<ShootListItem[]>([]);
  const [townCenters, setTownCenters] = useState<Set<number>>(() => new Set());
  const [shoot, setShoot] = useState<Shoot | null>(null);
  const [savedPhotoIndex, setSavedPhotoIndex] = useState<number | null>(null);
  const [bracketSize, setBracketSize] = useState(1);
  const [editShoot, setEditShoot] = useState<{ slug: string; original: ShootSettings } | null>(null);
  const [setup, setSetup] = useState<ShootDraft | null>(null);
  const createSlug = useRef('');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [notice, setNotice] = useState('');
  const [settingsStatus, setSettingsStatus] = useState('');
  const [savingFilename, setSavingFilename] = useState('');
  const [gettingGps, setGettingGps] = useState(false);
  const [last, setLast] = useState('');
  const [first, setFirst] = useState('');
  const [site, setSite] = useState('');
  const [point, setPoint] = useState('');
  const [azimuthSource, setAzimuthSource] = useState<AzimuthSource>('pivot_from_ref_obj');
  const [referenceName, setReferenceName] = useState('');
  const [referenceShape, setReferenceShape] = useState<ReferenceShape>('rectangle');
  const [reference, setReference] = useState('');
  const [referencePoints, setReferencePoints] = useState<[string, string]>(['', '']);
  const [offsetUnknown, setOffsetUnknown] = useState(false);
  const [azimuth, setAzimuth] = useState<AzimuthReading | null>(null);
  const [lastStartingAzimuth, setLastStartingAzimuth] = useState<StartingAzimuth | null>(null);
  const [artifae, setArtifae] = useState('');
  const [reverseArtifae, setReverseArtifae] = useState(false);
  const [autoGps, setAutoGps] = useState(true);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => setKeyboardHeight(endCoordinates.height));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  const api = <T,>(path: string, method = 'GET', body?: object) =>
    requestJson<T>(settings, `/api/awim${path}`, body
      ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });

  const captureBracketSize = async (next: Shoot) => {
    const stored = Number(await SecureStore.getItemAsync(bracketKey(key, next.slug)));
    return Number.isInteger(stored) && stored >= 1 && stored <= 999 ? stored : next.defaultBracketSize;
  };

  const restoreReference = (fields: Fields | undefined) => {
    const shape = fields?.AzRefObj_Shape;
    setReferenceShape(shape === 'line' || shape === 'triangle' || shape === 'pentagon' ? shape : 'rectangle');
    setReference(valueOf(fields?.AzRefObj_OneSideActualAz));
    setOffsetUnknown(fields?.AzRefObj_GuessAz != null && fields.AzRefObj_OneSideActualAz == null);
    setReferencePoints([
      referencePointText(fields?.AzRefObj_Pt1Latitude, fields?.AzRefObj_Pt1Longitude),
      referencePointText(fields?.AzRefObj_Pt2Latitude, fields?.AzRefObj_Pt2Longitude),
    ]);
  };

  const openShoot = async (next: Shoot) => {
    const size = await captureBracketSize(next);
    const recent = next.photos.at(-1)?.measurements;
    Keyboard.dismiss();
    setShoot(next);
    setSavedPhotoIndex(null);
    setSetup(null);
    setBracketSize(size);
    setLast(nextFrame(next, size));
    setFirst('');
    setSite(valueOf(recent?.SiteName));
    setPoint(valueOf(recent?.PointName));
    const previousReference = lastReference(next.photos);
    setReferenceName(valueOf(previousReference?.AzRefObj_Name));
    setLastStartingAzimuth(lastStartingAzimuthInShoot(next.photos, previousReference?.AzRefObj_Name));
    setAzimuthSource('pivot_from_ref_obj');
    restoreReference(previousReference);
    setAzimuth(null);
    setArtifae('');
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
      const [encoded, savedArtifaeSign] = await Promise.all([
        SecureStore.getItemAsync(storageKey),
        SecureStore.getItemAsync(artifaeSignKey).catch((error) => {
          if (active) setNotice(`Could not load the Artifae sign setting. ${message(error)}`);
          return null;
        }),
      ]);
      if (!active) return;
      setKey(storageKey);
      if (encoded) setPending(JSON.parse(encoded) as Pending);
      setReverseArtifae(savedArtifaeSign === 'true');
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
    setSettingsStatus('');
    try { await action(); } catch (error) { setNotice(message(error)); }
    finally { working.current = false; setSavingFilename(''); setBusy(false); }
  };

  const toggleArtifaeSign = () => void run(async () => {
    const next = !reverseArtifae;
    await SecureStore.setItemAsync(artifaeSignKey, String(next));
    setReverseArtifae(next);
  });

  const saveShoot = () => void run(async () => {
    if (!setup) return;
    const values = shootValues(setup);
    if (editShoot) {
      const changed = (Object.keys(values) as Array<keyof ShootSettings>)
        .filter((field) => values[field] !== editShoot.original[field]);
      if (changed.length) {
        const input = Object.fromEntries(changed.map((field) => [field, values[field]]));
        try {
          const updated = await api<Shoot>(`/shoots/${editShoot.slug}`, 'PATCH', input);
          const actual = shootValues(shootDraft(updated));
          if (changed.some((field) => actual[field] !== values[field])) {
            throw new Error('AWIM did not return the requested settings. Reopen the shoot to check which changes were saved.');
          }
          if (changed.includes('defaultBracketSize')) await SecureStore.deleteItemAsync(bracketKey(key, editShoot.slug));
          setShoots((items) => items.map((item) => item.slug === updated.slug ? updated : item));
          setSettingsStatus('Shoot settings saved.');
        } catch (error) {
          const unsupported = error instanceof ApiError && error.status === 422
            && /(?:name|filenamePrefix|filenameSuffix|frameDigits|defaultBracketSize): Extra inputs are not permitted/u.test(error.message);
          if (unsupported && changed.length === 1 && changed[0] === 'defaultBracketSize') {
            await SecureStore.setItemAsync(bracketKey(key, editShoot.slug), String(values.defaultBracketSize));
            setSettingsStatus('Bracket count saved for this phone.');
          } else if (unsupported) {
            throw new Error('AWIM needs an API update to save the shoot name, filename format, or shared bracket count. Your edits are still here.');
          } else {
            throw error;
          }
        }
      }
      Keyboard.dismiss();
      setSetup(null);
      setEditShoot(null);
      return;
    }
    const Crypto = await import('expo-crypto');
    if (!createSlug.current) {
      const prefix = values.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'shoot';
      createSlug.current = `${prefix}-${Crypto.randomUUID().slice(0, 8)}`;
    }
    const slug = createSlug.current;
    const next = await api<Shoot>(`/shoots/${slug}`, 'PUT', { ...values, slug });
    setShoots((items) => items.some((item) => item.slug === slug) ? items : [next, ...items]);
    await openShoot(next);
  });

  const send = async (record: Pending, savingSince: number) => {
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
    const size = reopened === shoot ? bracketSize : await captureBracketSize(reopened);
    const remaining = 2000 - (Date.now() - savingSince);
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
    await SecureStore.deleteItemAsync(key);
    setPending(null);
    const photos = reopened.photos.some((item) => item.photoId === photo.photoId) ? reopened.photos : [...reopened.photos, photo];
    const updated = { ...reopened, photos };
    setShoot(updated);
    setSavedPhotoIndex(null);
    setBracketSize(size);
    setSetup(null);
    setSite(valueOf(photo.measurements.SiteName));
    setPoint(valueOf(photo.measurements.PointName));
    if (reopened !== shoot) {
      const previousReference = lastReference(photos);
      setAzimuthSource('pivot_from_ref_obj');
      setReferenceName(valueOf(previousReference?.AzRefObj_Name));
      setLastStartingAzimuth(lastStartingAzimuthInShoot(photos, previousReference?.AzRefObj_Name));
      restoreReference(previousReference);
    }
    setLast(nextFrame(updated, size));
    setFirst('');
    setAzimuth(null);
    setArtifae('');
  };

  const recordNow = () => {
    const savingSince = Date.now();
    const recordedAtUtc = new Date(savingSince).toISOString();
    void run(async () => {
      if (pending) return send(pending, savingSince);
      if (!shoot || !key || savedPhotoIndex !== null) return;
      if (!/^\d+$/u.test(last) || last.length > shoot.frameDigits || (first && (!/^\d+$/u.test(first) || first.length > shoot.frameDigits))) {
        throw new Error(`Enter a frame ID with up to ${shoot.frameDigits} digits.`);
      }
      const start = first ? Number(first) : Number(last) - bracketSize + 1;
      if (start < 0 || start > Number(last)) throw new Error('Enter a valid first frame for this bracket.');
      const altitude = numeric(artifae);
      if (altitude !== null && (!Number.isFinite(altitude) || Math.abs(altitude) > 90)) {
        throw new Error('Artifae must be between −90° and 90°.');
      }
      const usesReference = azimuthSource === 'pivot_from_ref_obj';
      const usesCoordinates = usesReference || azimuthSource === 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong';
      const offset = usesReference && !offsetUnknown ? parseReferenceOffset(reference) : null;
      if (usesReference && !offsetUnknown && reference.trim() && offset === null) {
        throw new Error('Enter a reference offset between −360° and 360°, or choose “Ref azimuth unknown: defer snap.”');
      }
      const point1 = usesCoordinates ? parseReferencePoint(referencePoints[0], 1) : null;
      const point2 = usesCoordinates ? parseReferencePoint(referencePoints[1], 2) : null;
      const filename = cameraFilename(shoot, last);
      Keyboard.dismiss();
      setSavingFilename(filename);
      let coordinates: Awaited<ReturnType<typeof phoneCoordinates>> | undefined;
      if (autoGps) {
        setGettingGps(true);
        try {
          coordinates = await phoneCoordinates();
        } catch (error) {
          throw new Error(`${message(error)} Uncheck Save phone GPS with each photo to record without coordinates.`);
        } finally {
          setGettingGps(false);
        }
      }
      const centers = new Set(shoot.photos.map((photo) => photo.locationId));
      const locationId = centers.size === 1 ? shoot.photos[0]?.locationId : null;
      const Crypto = await import('expo-crypto');
      const capture: Capture = {
        requestId: Crypto.randomUUID(),
        recordedAtUtc,
        lastFrameId: last,
        bracketSize,
        ...(first ? { firstFrameId: first } : {}),
        ...(locationId != null && townCenters.has(locationId) ? { locationId } : {}),
        measurements: {
          SiteName: site.trim() || null,
          PointName: point.trim() || null,
          AzSource: azimuthSource,
          ...(azimuth?.kind === 'direct' ? { Azimuth: azimuth.angle } : {}),
          ...(usesReference ? { AzRefObj_Name: referenceName.trim() || null, AzRefObj_Shape: referenceShape } : {}),
          ...(offset === null ? {} : { AzRefObj_OneSideActualAz: offset }),
          ...(azimuth?.kind === 'reference' ? referenceMeasurements(azimuth) : {}),
          ...(point1 ? { AzRefObj_Pt1Latitude: point1.latitude, AzRefObj_Pt1Longitude: point1.longitude } : {}),
          ...(point2 ? { AzRefObj_Pt2Latitude: point2.latitude, AzRefObj_Pt2Longitude: point2.longitude } : {}),
          ...(altitude === null ? {} : { Artifae: altitude, ArtSource: 'direct from user' }),
          ...coordinates,
        },
      };
      const attempt = { slug: shoot.slug, frameDigits: shoot.frameDigits, filename, capture };
      await SecureStore.setItemAsync(key, JSON.stringify(attempt));
      setPending(attempt);
      await send(attempt, savingSince);
    });
  };

  const firstNumber = Number(last) - bracketSize + 1;
  const width = shoot?.frameDigits ?? 1;
  const firstShown = last && Number.isInteger(firstNumber) && firstNumber >= 0 && firstNumber <= Number(last) ? String(firstNumber).padStart(width, '0') : '';
  const updateSetup = (field: keyof typeof blankSetup) => (value: string) => setSetup((current) => current && { ...current, [field]: value });
  const previewDigits = Math.min(12, Math.max(1, Number(setup?.digits) || 1));
  const pendingWidth = pending?.frameDigits ?? shoot?.frameDigits ?? 1;
  const pendingBracket = pending?.capture.bracketSize ?? shoot?.defaultBracketSize;
  const pendingFirst = pending?.capture.firstFrameId ?? (pending && pendingBracket
    ? String(Number(pending.capture.lastFrameId) - pendingBracket + 1) : '');
  const pendingFrames = pending && rangeText(pendingFirst ? pendingFirst.padStart(pendingWidth, '0') : '',
    pending.capture.lastFrameId.padStart(pendingWidth, '0'));
  const lastSaved = shoot?.photos.at(-1)?.cameraReference;
  const savedPhotoCount = shoot?.photos.length ?? 0;
  const savedPhoto = savedPhotoIndex === null ? undefined : shoot?.photos[savedPhotoIndex];
  const displayedPhoto = savedPhoto?.cameraReference ?? lastSaved;
  const showingSave = !!pending || !!savingFilename;
  return <SafeAreaView style={styles.page}>
    <View style={styles.header}><Text style={styles.title}>AWIM</Text><Button title="Close" disabled={busy} onPress={onClose} /></View>
    <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView key={showingSave ? 'pending' : editShoot ? 'settings' : setup ? 'new' : shoot ? 'capture' : 'shoots'}
        contentContainerStyle={[styles.form, { paddingBottom: keyboardHeight ? keyboardHeight + 40 : 40 }]}
        keyboardShouldPersistTaps="handled">
        {!!notice && <Text accessibilityRole="alert" style={styles.error}>{notice}</Text>}
        {!!settingsStatus && <Text style={styles.success}>{settingsStatus}</Text>}
        {showingSave ? <>
          <Text style={styles.label} accessibilityLiveRegion="polite">{gettingGps ? 'Getting phone GPS…' : busy ? 'Saving photo…' : 'Photo awaiting confirmation'}</Text>
          <Text style={styles.heading}>{savingFilename || pending?.filename || pendingFrames}</Text>
          {!busy && <Button title="Retry save" primary disabled={!key} onPress={recordNow} />}
        </> : setup ? <>
          <Text style={styles.heading}>{editShoot ? 'Shoot settings' : 'New shoot'}</Text>
          <Field label="Shoot name" value={setup.name} onChange={updateSetup('name')} maxLength={256} />
          <Field label="Filename prefix" value={setup.prefix} onChange={updateSetup('prefix')} maxLength={100} />
          <Field label="Frame digits" value={setup.digits} onChange={updateSetup('digits')} keyboardType="number-pad" maxLength={2} />
          <Field label="Filename suffix" value={setup.suffix} onChange={updateSetup('suffix')} maxLength={100} />
          <Text style={styles.hint}>Filename preview · {setup.prefix}{'1'.padStart(previewDigits, '0')}{setup.suffix}</Text>
          <Field label="Bracket size (optional, defaults to 1)" value={setup.size} onChange={updateSetup('size')} keyboardType="number-pad" maxLength={3} />
          <Field label="Camera time error (seconds)" value={setup.clock} onChange={updateSetup('clock')} keyboardType="numbers-and-punctuation" />
          <Field label="UTC offset (hours)" value={setup.zone} onChange={updateSetup('zone')} keyboardType="numbers-and-punctuation" />
          {editShoot && <Text style={styles.hint}>Clock changes also apply to photos already recorded in this shoot.</Text>}
          <Button title={editShoot ? 'Save settings' : 'Start shoot'} primary disabled={busy} onPress={saveShoot} />
          <Button title="Back to shoots" disabled={busy} onPress={() => {
            Keyboard.dismiss();
            setSetup(null);
            setEditShoot(null);
            setNotice('');
          }} />
        </> : shoot ? <>
          <View style={styles.shootRow}>
            <Text style={[styles.heading, styles.shootTitle]}>{shoot.name}</Text>
            <Button title="Back to shoots" disabled={busy} onPress={() => { Keyboard.dismiss(); setShoot(null); setNotice(''); }} />
          </View>
          {displayedPhoto && <View style={styles.savedPhoto}>
            <Text style={styles.success} accessibilityLiveRegion="polite">
              {savedPhotoIndex === null ? 'Last photo saved' : `Saved photo ${savedPhotoIndex + 1} of ${savedPhotoCount}`}
            </Text>
            <View style={styles.savedDetails}>
              <Text style={[styles.heading, styles.savedDetail]}>
                {cameraFilename(displayedPhoto.filenameFormat ?? shoot, displayedPhoto.lastFrameId)}
              </Text>
              {!savedPhoto && displayedPhoto.firstFrameId !== displayedPhoto.lastFrameId &&
                <Text style={[styles.hint, styles.savedDetail]}>({rangeText(displayedPhoto.firstFrameId, displayedPhoto.lastFrameId)})</Text>}
            </View>
          </View>}
          <Text style={styles.label}>HDR bracket</Text>
          <View style={styles.bracketRow}>
            <Button title="Previous" accessibilityLabel="Previous saved photo"
              disabled={busy || savedPhotoCount === 0 || savedPhotoIndex === 0}
              onPress={() => {
                Keyboard.dismiss();
                setSavedPhotoIndex((index) => Math.max(0, (index ?? savedPhotoCount) - 1));
              }} />
            <TextInput accessibilityLabel="First frame" value={savedPhoto?.cameraReference.firstFrameId ?? first}
              editable={!savedPhoto} placeholder={firstShown || 'First'}
              placeholderTextColor={firstShown ? colors.ink : colors.dim} style={styles.frameInput} keyboardType="number-pad"
              maxLength={savedPhoto ? undefined : width} onChangeText={setFirst} />
            <Text style={styles.label}>–</Text>
            <TextInput accessibilityLabel="Last frame" value={savedPhoto?.cameraReference.lastFrameId ?? last}
              editable={!savedPhoto} placeholder="Last" placeholderTextColor={colors.dim}
              style={styles.frameInput} keyboardType="number-pad" maxLength={savedPhoto ? undefined : width} onChangeText={setLast} />
            <Button title="Next" accessibilityLabel={savedPhotoIndex === savedPhotoCount - 1 ? 'Return to new photo' : 'Next saved photo'}
              disabled={busy || savedPhotoIndex === null}
              onPress={() => setSavedPhotoIndex((index) => index !== null && index + 1 < savedPhotoCount ? index + 1 : null)} />
          </View>
          {savedPhoto ? <SavedMeasurements fields={savedPhoto.measurements} /> : <>
            <Field label="Site name" value={site} onChange={setSite} maxLength={100} />
            <Field label="Point name" value={point} onChange={setPoint} maxLength={100} />
            <AwimMeasurements source={azimuthSource} setSource={setAzimuthSource}
              referenceName={referenceName} setReferenceName={setReferenceName} shape={referenceShape} setShape={setReferenceShape}
              referencePoints={referencePoints} setReferencePoints={setReferencePoints}
              reference={reference} setReference={setReference} offsetUnknown={offsetUnknown} setOffsetUnknown={setOffsetUnknown}
              azimuth={azimuth}
              setAzimuth={setAzimuth} lastStartingAzimuth={lastStartingAzimuth} setLastStartingAzimuth={setLastStartingAzimuth}
              artifae={artifae} setArtifae={setArtifae} reverseArtifae={reverseArtifae}
              artifaeSignDisabled={busy} toggleArtifaeSign={toggleArtifaeSign} />
            <Pressable accessibilityRole="checkbox" accessibilityLabel="Save phone GPS with each photo"
              accessibilityState={{ checked: autoGps }} style={styles.checkboxRow} onPress={() => setAutoGps((value) => !value)}>
              <View style={[styles.checkbox, autoGps && styles.checkedBox]}>
                {autoGps && <Text style={styles.checkmark}>✓</Text>}
              </View>
              <Text style={styles.label}>Save phone GPS with each photo</Text>
            </Pressable>
            <Button title="Record photo" primary disabled={busy || !last} onPress={recordNow} />
          </>}
        </> : <>
          <Button title="New shoot" primary disabled={busy || !key} onPress={() => { createSlug.current = ''; setSetup(blankSetup); setNotice(''); }} />
          {shoots.map((item) => <View key={item.slug} style={styles.shootRow}>
            <View style={styles.shootButton}><Button title={item.name} disabled={busy}
              onPress={() => void run(async () => openShoot(await api<Shoot>(`/shoots/${item.slug}`)))} /></View>
            <Button title="Settings" accessibilityLabel={`Settings for ${item.name}`} disabled={busy} onPress={() => void run(async () => {
              const selected = await api<Shoot>(`/shoots/${item.slug}`);
              const draft = shootDraft(selected, await captureBracketSize(selected));
              setEditShoot({ slug: selected.slug, original: shootValues(draft) });
              setSetup(draft);
            })} />
          </View>)}
          {!shoots.length && busy && <Text style={styles.hint}>Loading shoots…</Text>}
          {!!notice && !!key && <Button title="Reload shoots" disabled={busy} onPress={() => void run(async () => setShoots(await api('/shoots')))} />}
        </>}
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

export function AwimModal({ settings, onClose }: { settings: ConnectionSettings; onClose: () => void }) {
  return <Modal animationType="slide" onRequestClose={onClose}><AwimCapture settings={settings} onClose={onClose} /></Modal>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, borderBottomWidth: 1, borderColor: colors.border },
  title: { color: colors.ink, fontSize: 24, fontWeight: '800' },
  form: { padding: 16, gap: 14 },
  heading: { color: colors.ink, fontSize: 29, fontWeight: '800', fontVariant: ['tabular-nums'] },
  shootTitle: { flex: 1, minWidth: 0 },
  savedPhoto: { backgroundColor: colors.surface, borderRadius: 8, padding: 12, gap: 4 },
  savedDetails: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  savedDetail: { flexShrink: 1, minWidth: 0 },
  savedMeasurements: { gap: 12 },
  savedMeasurement: { gap: 3 },
  bracketRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  frameInput: { flex: 1, minWidth: 0, color: colors.ink, borderWidth: 1, borderColor: colors.border,
    borderRadius: 7, paddingHorizontal: 4, paddingVertical: 0, minHeight: 40, textAlign: 'center', fontVariant: ['tabular-nums'] },
  shootRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  shootButton: { flex: 1, minWidth: 0 },
  field: { gap: 5 },
  checkboxRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkbox: { width: 22, height: 22, borderRadius: 4, borderWidth: 1, borderColor: colors.accent,
    alignItems: 'center', justifyContent: 'center' },
  checkedBox: { backgroundColor: colors.accentPressed },
  checkmark: { color: colors.ink, fontSize: 14, fontWeight: '800' },
  label: { color: colors.ink, fontWeight: '600' },
  input: { color: colors.ink, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 45 },
  hint: { color: colors.muted },
  error: { color: colors.error },
  success: { color: colors.success },
});
