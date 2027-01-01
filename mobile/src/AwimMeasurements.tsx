import React, { useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import {
  azimuthSources, compassGuesses, parseReferenceOffset, referenceSideBearings,
  roundAngle as round, shapeLabels, storeBearing as storedBearing, type AzimuthSource, type ReferenceShape,
} from '../../shared/awimAzimuth';
export { azimuthSources, parseReferenceOffset, referenceSideBearings, type AzimuthSource, type ReferenceShape } from '../../shared/awimAzimuth';
import { AwimCompassRose } from './AwimCompassRose';
import { colors } from './theme';

export type AzimuthReading = {
  kind: 'reference';
  offset: number | null;
  bearing: number;
  rotation: number;
} | { kind: 'direct'; angle: number };
export type StartingAzimuth = { bearing: number; deferred: boolean };

export function parseReferencePoint(value: string, point: number) {
  if (!value.trim()) return null;
  const parts = value.split(',').map((part) => part.trim());
  const [latitude, longitude] = parts.map(Number);
  if (parts.length !== 2 || parts.some((part) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(part))
    || latitude === undefined || longitude === undefined || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw new Error(`Enter point ${point} as latitude, longitude. Latitude must be within ±90° and longitude within ±180°.`);
  }
  return { latitude, longitude };
}

const degrees = (radians: number) => radians * 180 / Math.PI;
export function referenceMeasurements(reading: Extract<AzimuthReading, { kind: 'reference' }>) {
  const deferred = reading.offset === null;
  return {
    AzRefObj_OneSideActualAz: reading.offset,
    AzRefObj_GuessAz: deferred ? reading.bearing : null,
    AzRefObj_SnappedAz: deferred ? null : reading.bearing,
    Azimuth: deferred ? null : storedBearing(reading.bearing + reading.rotation),
    RefTripodDirectionPivoted: reading.rotation < 0 ? 'left' : 'right',
    RefTripod_BeforePivot: 0,
    RefTripod_AfterPivot: Math.abs(reading.rotation),
  };
}

const readingIntervalSeconds = 0.1;
const decimalText = (value: string) => value.replace(',', '.');
const flipSign = (value: string) => value.startsWith('-') ? value.slice(1) : `-${value}`;

function Choice<T extends string>({ label, value, options, onChange, compact }: {
  label: string;
  value: T | null;
  options: Record<T, string>;
  onChange?: (value: T) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const displayValue = value === null ? '—' : options[value];
  return <View style={compact && styles.shapeChoice}>
    {onChange ? <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${displayValue}`}
      accessibilityState={{ expanded }} style={[styles.input, styles.choiceButton]}
      onPress={() => { Keyboard.dismiss(); setExpanded(!expanded); }}>
      <Text style={styles.choiceText}>{displayValue} ⌄</Text>
    </Pressable> : <View style={[styles.input, styles.choiceButton]} accessible accessibilityLabel={`${label}, ${displayValue}`}>
      <Text style={styles.choiceText}>{displayValue}</Text>
    </View>}
    {onChange && expanded && <View style={styles.choiceOptions}>
      {(Object.keys(options) as T[]).map((option) => <Pressable key={option} accessibilityRole="radio"
        accessibilityState={{ checked: option === value }} style={styles.choiceOption}
        onPress={() => { setExpanded(false); onChange(option); }}>
        <Text style={[styles.choiceText, option === value && styles.selectedChoice]}>{options[option]}</Text>
      </Pressable>)}
    </View>}
  </View>;
}

type MeasurementControls = {
  setSource: (value: AzimuthSource) => void;
  setReferenceName: (value: string) => void;
  setShape: (value: ReferenceShape) => void;
  setReference: (value: string) => void;
  setReferencePoints: (value: [string, string]) => void;
  setOffsetUnknown: (value: boolean) => void;
  setAzimuth: (value: AzimuthReading | null) => void;
  lastStartingAzimuth: StartingAzimuth | null;
  setLastStartingAzimuth: (value: StartingAzimuth) => void;
  setArtifae: (value: string) => void;
  reverseArtifae: boolean;
  artifaeSignDisabled: boolean;
  toggleArtifaeSign: () => void;
  manualAzimuth?: { value: string; set: (value: string) => void };
  pivotDraft?: { starting: string; rotation: string; setStarting: (value: string) => void; setRotation: (value: string) => void };
};

export type AwimMeasurementData = {
  source: AzimuthSource | null;
  referenceName: string;
  shape: ReferenceShape | null;
  reference: string;
  referencePoints: [string, string];
  offsetUnknown: boolean;
  artifae: string;
  azimuth?: AzimuthReading | null;
  compass?: Pick<React.ComponentProps<typeof AwimCompassRose>, 'heading' | 'startingBearing' | 'pivot' | 'deferred'>;
};

export function AwimMeasurements({
  source, referenceName, shape, reference, referencePoints, offsetUnknown, azimuth, artifae, compass,
  controls,
}: AwimMeasurementData & { controls?: MeasurementControls }) {
  const editable = controls !== undefined;
  const [mode, setMode] = useState<'azimuth' | 'artifae' | null>(null);
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState<number | null>(null);
  const [flat, setFlat] = useState(false);
  const [gyroReady, setGyroReady] = useState(false);
  const [anchor, setAnchor] = useState<number | null>(null);
  const anchorRef = useRef<typeof anchor>(null);
  const turn = useRef(0);
  const previous = useRef<{ z: number; time: number } | null>(null);
  const lastDisplay = useRef(-Infinity);
  const flatRef = useRef(false);
  const [manualInput, setManualInput] = useState('');
  const manual = controls?.manualAzimuth?.value ?? manualInput;
  const setManual = controls?.manualAzimuth?.set ?? setManualInput;
  const known = offsetUnknown ? null : parseReferenceOffset(reference);
  const resetAnchor = () => {
    anchorRef.current = null;
    turn.current = 0;
    setAnchor(null);
  };
  const changeMode = (next: typeof mode) => {
    resetAnchor();
    previous.current = null;
    lastDisplay.current = -Infinity;
    flatRef.current = false;
    setFlat(false);
    setGyroReady(false);
    setLive(null);
    setNotice('');
    setMode(next);
  };

  useEffect(() => {
    if (!mode || !editable) return;
    let active = true;
    const subscriptions: Array<{ remove: () => void }> = [];
    let tiltSamples: Array<{ angle: number; timestamp: number }> = [];
    const display = (angle: number | null, timestamp: number) => {
      if (timestamp - lastDisplay.current + 0.000001 < readingIntervalSeconds) return;
      lastDisplay.current = timestamp;
      setLive(angle);
    };
    const stopTracking = () => {
      active = false;
      for (const subscription of subscriptions) subscription.remove();
    };
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        stopTracking();
        changeMode(null);
      }
    });
    void (async () => {
      if (!requireOptionalNativeModule('ExponentAccelerometer')
        || (mode === 'azimuth' && !requireOptionalNativeModule('ExponentGyroscope'))) {
        throw new Error('Install a new phone build to use AWIM motion sensors, or enter the angle manually.');
      }
      const { Accelerometer, Gyroscope } = await import('expo-sensors');
      if (!await Accelerometer.isAvailableAsync() || (mode === 'azimuth' && !await Gyroscope.isAvailableAsync())) {
        throw new Error('Motion sensors are unavailable. Enter the angle manually.');
      }
      const sensor = mode === 'azimuth' ? Gyroscope : Accelerometer;
      if (!(await sensor.requestPermissionsAsync()).granted) {
        throw new Error('Allow motion access or enter the angle manually.');
      }
      if (!active) return;
      Accelerometer.setUpdateInterval(mode === 'artifae' ? 20 : 50);
      subscriptions.push(Accelerometer.addListener(({ x, y, z, timestamp }) => {
        if (!active) return;
        const magnitude = Math.hypot(x, y, z);
        const stable = magnitude >= 0.85 && magnitude <= 1.15;
        if (mode === 'azimuth') {
          const up = (Platform.OS === 'ios' ? -z : z) / magnitude;
          const level = stable && up > 0.96;
          flatRef.current = level;
          setFlat(level);
          if (stable && up < 0.9 && anchorRef.current !== null) {
            anchorRef.current = null;
            setAnchor(null);
            turn.current = 0;
            setLive(0);
            setNotice('The phone tilted. Lay it flat and select a starting azimuth again.');
          }
        } else {
          // Use the axis across the phone, 90° from the top-edge azimuth orientation.
          const across = Platform.OS === 'ios' ? -x : x;
          if (stable) {
            tiltSamples = tiltSamples.filter((sample) => sample.timestamp >= timestamp - readingIntervalSeconds);
            tiltSamples.push({ angle: degrees(Math.atan2(across, Math.hypot(y, z))), timestamp });
            display(tiltSamples.reduce((sum, sample) => sum + sample.angle, 0) / tiltSamples.length, timestamp);
          } else {
            tiltSamples = [];
            display(null, timestamp);
          }
        }
      }));
      if (mode === 'azimuth') {
        Gyroscope.setUpdateInterval(20);
        subscriptions.push(Gyroscope.addListener(({ z, timestamp }) => {
          if (!active) return;
          const last = previous.current;
          previous.current = { z, time: timestamp };
          if (!last) {
            setGyroReady(true);
            return;
          }
          const elapsed = timestamp - last.time;
          if (elapsed <= 0) return;
          if (elapsed > 0.3) {
            if (anchorRef.current !== null) {
              anchorRef.current = null;
              turn.current = 0;
              setAnchor(null);
              setLive(0);
              setNotice('Motion readings paused. Select a starting azimuth again.');
            }
            return;
          }
          if (anchorRef.current !== null) {
            turn.current -= degrees((last.z + z) * 0.5 * elapsed);
            display(turn.current, timestamp);
          }
        }));
      }
    })().catch((error: Error) => { if (active) setNotice(error.message); });
    return () => { stopTracking(); app.remove(); };
  }, [mode, editable]);

  const changeOffset = () => {
    resetAnchor();
    if (azimuth?.kind === 'reference') controls?.setAzimuth(null);
  };
  const snap = (bearing: number) => {
    if (!flatRef.current || !previous.current) return;
    anchorRef.current = bearing;
    turn.current = 0;
    lastDisplay.current = previous.current.time;
    controls?.setLastStartingAzimuth({ bearing, deferred: offsetUnknown });
    setNotice('');
    setAnchor(bearing);
    setLive(0);
  };
  const freeze = () => {
    const selected = anchorRef.current;
    if (selected === null || !flatRef.current) return;
    controls?.setAzimuth({ kind: 'reference', offset: known, bearing: selected, rotation: round(live ?? 0) });
    changeMode(null);
  };
  const manualAngle = manual.trim() === '' ? NaN : Number(manual);
  const usesReference = source === 'pivot_from_ref_obj'
    || (source === null && (shape !== null || referenceName !== '' || compass?.startingBearing != null));
  const usesCoordinates = source === 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong';
  const snapModeLabel = offsetUnknown ? 'Ref azimuth unknown: defer snap' : 'Ref azimuth known: snap now';
  const bearings = offsetUnknown ? compassGuesses : known === null || shape === null ? [] : referenceSideBearings(known, shape);
  const lastStartingAzimuth = controls?.lastStartingAzimuth;
  const remembered = lastStartingAzimuth?.deferred === offsetUnknown && bearings.includes(lastStartingAzimuth.bearing)
    ? lastStartingAzimuth.bearing : null;
  const frozen = azimuth?.kind === 'reference' ? azimuth : null;
  const pivot = round(live ?? 0);
  const measuredArtifae = live === null ? null : (controls?.reverseArtifae ? -live : live);
  return <View style={styles.section}>
    <Text style={styles.label}>Azimuth</Text>
    <Text style={styles.hint}>Azimuth source</Text>
    <Choice<AzimuthSource> label="Azimuth source" value={source} options={azimuthSources} onChange={controls && ((value) => {
      if (value === source) return;
      controls.setSource(value);
      controls.setAzimuth(null);
      setManualInput('');
      changeMode(null);
    })} />
    {usesReference && <>
      <Text style={styles.subheading}>Step 1 · Reference object details</Text>
      <View style={styles.referenceRow}>
        <TextInput accessibilityLabel="Reference object name" placeholder="Name" placeholderTextColor={colors.dim}
          style={[styles.input, styles.flex]}
          value={referenceName} maxLength={100} autoCorrect={false} autoCapitalize="none"
          editable={editable} onChangeText={controls?.setReferenceName} />
        <Choice<ReferenceShape> compact label="Reference object shape" value={shape} options={shapeLabels}
          onChange={controls && ((value) => { if (value !== shape) { controls.setShape(value); changeOffset(); } })} />
        <Text style={[styles.hint, styles.fieldLabel]}>Offset</Text>
        <TextInput accessibilityLabel="Reference offset from north in degrees" placeholder="°" placeholderTextColor={colors.dim}
          style={[styles.input, styles.offsetInput, offsetUnknown && styles.disabled]} keyboardType="decimal-pad"
          value={offsetUnknown ? '' : reference} editable={editable && !offsetUnknown}
          onChangeText={controls && ((value) => { controls.setReference(decimalText(value)); changeOffset(); })} />
      </View>
    </>}
    {(usesReference || usesCoordinates) && <View style={styles.referenceRow}>
      <Text style={[styles.hint, styles.fieldLabel]}>Lat, Long</Text>
      <Text style={[styles.hint, styles.fieldLabel]}>1</Text>
      <TextInput accessibilityLabel={usesCoordinates ? 'Camera latitude, longitude' : 'Point 1 latitude, longitude'}
        style={[styles.input, styles.flex]} value={referencePoints[0]} autoCorrect={false} editable={editable}
        keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
        onChangeText={controls && ((value) => controls.setReferencePoints([value, referencePoints[1]]))} />
      <Text style={[styles.hint, styles.fieldLabel]}>2</Text>
      <TextInput accessibilityLabel={usesCoordinates ? 'Reference point latitude, longitude' : 'Point 2 latitude, longitude'}
        style={[styles.input, styles.flex]} value={referencePoints[1]} autoCorrect={false} editable={editable}
        keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
        onChangeText={controls && ((value) => controls.setReferencePoints([referencePoints[0], value]))} />
    </View>}
    {usesReference ? <>
      <Text style={styles.subheading}>Steps 2–3 · Snap and Pivot</Text>
      <View style={styles.row}>
        <Pressable accessibilityRole="switch" accessibilityLabel={snapModeLabel}
          accessibilityState={{ checked: offsetUnknown, disabled: !editable }} disabled={!editable}
          onPress={controls && (() => { Keyboard.dismiss(); controls.setOffsetUnknown(!offsetUnknown); changeOffset(); })}
          style={[styles.button, offsetUnknown && styles.primary]}>
          <Text style={styles.buttonText}>{snapModeLabel}</Text>
        </Pressable>
        {mode !== 'azimuth' && <Button title="Measure azimuth" disabled={!editable || (known === null && !offsetUnknown)}
          onPress={() => { Keyboard.dismiss(); changeMode('azimuth'); }} />}
      </View>
      {mode !== 'azimuth' && controls?.pivotDraft && <View style={styles.referenceRow}>
        <View style={styles.flex}>
          <Text style={styles.hint}>{offsetUnknown ? 'Guess (°)' : 'Starting azimuth (°)'}</Text>
          <TextInput accessibilityLabel={offsetUnknown ? 'Guessed starting azimuth' : 'Starting azimuth'}
            style={styles.input} keyboardType="decimal-pad" value={controls.pivotDraft.starting}
            onChangeText={(value) => controls.pivotDraft?.setStarting(decimalText(value))} />
        </View>
        <View style={styles.flex}>
          <Text style={styles.hint}>Signed pivot (°)</Text>
          <TextInput accessibilityLabel="Signed pivot in degrees" style={styles.input}
            keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'} value={controls.pivotDraft.rotation}
            onChangeText={(value) => controls.pivotDraft?.setRotation(decimalText(value))} />
        </View>
      </View>}
      {mode === 'azimuth' ? <>
        <Text style={styles.hint}>{offsetUnknown ? 'Guess starting azimuth' : 'Snap to starting azimuth'}</Text>
        <AwimCompassRose heading={anchor === null ? null : storedBearing(anchor + pivot)}
          startingBearing={anchor} pivot={pivot} deferred={offsetUnknown}
          selection={{ bearings, remembered, enabled: flat && gyroReady, onSelect: snap }}
          freeze={{ enabled: anchor !== null && flat, onPress: freeze }} />
        <Button title="Cancel azimuth measurement" onPress={() => changeMode(null)} />
      </> : compass ? <AwimCompassRose {...compass} /> : frozen &&
        <AwimCompassRose heading={storedBearing(frozen.bearing + frozen.rotation)}
          startingBearing={frozen.bearing} pivot={frozen.rotation} deferred={frozen.offset === null} />}
    </> : <>
      <View style={styles.row}>
        <TextInput accessibilityLabel="Known photo azimuth" placeholder="Known photo azimuth (°)" placeholderTextColor={colors.dim}
          style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={editable ? manual : String(compass?.heading ?? '')}
          editable={editable} onChangeText={editable ? (value) => setManual(decimalText(value)) : undefined} />
        <Button title="Use angle" disabled={!editable || !Number.isFinite(manualAngle) || manualAngle < 0 || manualAngle >= 360}
          onPress={() => { controls?.setAzimuth({ kind: 'direct', angle: storedBearing(manualAngle) }); setManualInput(''); changeMode(null); }} />
      </View>
      {compass ? <AwimCompassRose {...compass} /> : azimuth?.kind === 'direct' && <AwimCompassRose heading={azimuth.angle} />}
    </>}
    <Text style={styles.label}>Artifae</Text>
    <View style={styles.row}>
      <TextInput accessibilityLabel="Artifae in degrees" placeholder="Angle above or below level (°)" placeholderTextColor={colors.dim}
        style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={artifae} editable={editable}
        onChangeText={controls && ((value) => controls.setArtifae(decimalText(value)))} />
      <Button title="±" accessibilityLabel="Change entered angle sign" disabled={!editable}
        onPress={() => controls?.setArtifae(flipSign(artifae))} />
    </View>
    {mode !== 'artifae' ? <Button title="Measure artifae" disabled={!editable}
      onPress={() => { Keyboard.dismiss(); changeMode('artifae'); }} /> : controls && <>
      <Text style={styles.hint}>Hold the phone sideways against the camera with its right long edge toward the lens. Hold still to freeze.</Text>
      <View style={styles.readingRow}>
        <Text style={styles.heading}>{measuredArtifae === null ? '—' : `${measuredArtifae.toFixed(1)}°`}</Text>
        <Pressable accessibilityRole="switch" accessibilityLabel="Switch Artifae sign"
          accessibilityState={{ checked: controls.reverseArtifae, disabled: controls.artifaeSignDisabled }}
          disabled={controls.artifaeSignDisabled} onPress={controls.toggleArtifaeSign}
          style={[styles.button, controls.reverseArtifae && styles.primary, controls.artifaeSignDisabled && styles.disabled]}>
          <Text style={styles.buttonText}>{controls.reverseArtifae ? 'Switch sign · On' : 'Switch sign · Off'}</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Button title="Freeze artifae" disabled={measuredArtifae === null || controls.artifaeSignDisabled} onPress={() => {
          if (measuredArtifae !== null) {
            controls.setArtifae(String(round(measuredArtifae)));
            changeMode(null);
          }
        }} />
        <Button title="Cancel" onPress={() => changeMode(null)} />
      </View>
    </>}
    {!!notice && <Text accessibilityRole="alert" style={styles.hint}>{notice}</Text>}
  </View>;
}

export function Button({ title, onPress, disabled, primary, accessibilityLabel }: {
  title: string; onPress: () => void; disabled?: boolean; primary?: boolean; accessibilityLabel?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} disabled={disabled}
    style={[styles.button, primary && styles.primary, disabled && styles.disabled]}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  label: { color: colors.ink, fontSize: 17, fontWeight: '700', marginTop: 8 },
  subheading: { color: colors.ink, fontSize: 15, fontWeight: '700', marginTop: 4 },
  hint: { color: colors.muted, lineHeight: 20 },
  input: { color: colors.ink, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 44 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  readingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  referenceRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  fieldLabel: { minHeight: 44, textAlignVertical: 'center', paddingVertical: 12 },
  offsetInput: { width: 54 },
  shapeChoice: { width: 104 },
  choiceButton: { justifyContent: 'center' },
  choiceText: { color: colors.ink, fontSize: 14 },
  choiceOptions: { borderRadius: 8, backgroundColor: colors.elevated, marginTop: 4 },
  choiceOption: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 },
  selectedChoice: { color: colors.gold, fontWeight: '700' },
  flex: { flex: 1, minWidth: 0 },
  button: { backgroundColor: colors.elevated, borderRadius: 8, minHeight: 46, justifyContent: 'center', paddingHorizontal: 12, alignItems: 'center' },
  primary: { backgroundColor: colors.accentPressed },
  disabled: { opacity: 0.45 },
  buttonText: { color: colors.ink, fontWeight: '700' },
  heading: { color: colors.ink, fontSize: 25, fontWeight: '700', minWidth: 88, fontVariant: ['tabular-nums'] },
});
