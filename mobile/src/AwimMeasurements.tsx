import React, { useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type DimensionValue } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { colors } from './theme';

export type AzimuthReading = {
  kind: 'reference';
  offset: number | null;
  bearing: number;
  rotation: number;
} | { kind: 'direct'; angle: number };

export const azimuthSources = {
  pivot_from_ref_obj: 'Pivot from reference object',
  celestial_body_in_photo: 'Celestial body in photo',
  user_direct_entry: 'Direct entry',
  camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong: 'Camera and reference point coordinates',
  known_azimuth_to_pixel_in_photo: 'Known azimuth to a pixel in the photo',
} as const;
export type AzimuthSource = keyof typeof azimuthSources;
const shapeLabels = { line: 'Line', triangle: 'Triangle', rectangle: 'Rectangle', pentagon: 'Pentagon' } as const;
const shapeSides = { line: 2, triangle: 3, rectangle: 4, pentagon: 5 } as const;
export type ReferenceShape = keyof typeof shapeSides;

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
const normalize = (angle: number) => ((angle % 360) + 360) % 360;
const round = (number: number) => Math.round(number * 100) / 100;
const storedBearing = (angle: number) => round(normalize(round(angle)));

export function referenceSideBearings(offset: number, shape: ReferenceShape) {
  const sides = shapeSides[shape];
  return Array.from({ length: sides }, (_, index) => storedBearing(offset + index * 360 / sides));
}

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

export function parseReferenceOffset(text: string) {
  const angle = text.trim() ? Number(text) : NaN;
  return Math.abs(angle) < 360 ? storedBearing(angle) : null;
}
const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const ticks = Array.from({ length: 36 }, (_, index) => index * 10);
const radians = (angle: number) => angle * Math.PI / 180;
const tiltWindowSeconds = 0.1;
const decimalText = (value: string) => value.replace(',', '.');
const flipSign = (value: string) => value.startsWith('-') ? value.slice(1) : `-${value}`;

function rosePosition(angle: number, radius: number): { left: DimensionValue; top: DimensionValue } {
  return {
    left: `${50 + radius * Math.sin(radians(angle))}%`,
    top: `${50 - radius * Math.cos(radians(angle))}%`,
  };
}

function Choice<T extends string>({ label, value, options, onChange, compact }: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return <View style={compact && styles.shapeChoice}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${options[value]}`}
      accessibilityState={{ expanded }} style={[styles.input, styles.choiceButton]}
      onPress={() => { Keyboard.dismiss(); setExpanded(!expanded); }}>
      <Text style={styles.choiceText}>{options[value]} ⌄</Text>
    </Pressable>
    {expanded && <View style={styles.choiceOptions}>
      {(Object.keys(options) as T[]).map((option) => <Pressable key={option} accessibilityRole="radio"
        accessibilityState={{ checked: option === value }} style={styles.choiceOption}
        onPress={() => { setExpanded(false); onChange(option); }}>
        <Text style={[styles.choiceText, option === value && styles.selectedChoice]}>{options[option]}</Text>
      </Pressable>)}
    </View>}
  </View>;
}

function CompassRose({ snapReference, shape, offsetUnknown, anchor, pivot, canSnap, canFreeze, onSnap, onFreeze }: {
  snapReference: number | null;
  shape: ReferenceShape;
  offsetUnknown: boolean;
  anchor: number | null;
  pivot: number;
  canSnap: boolean;
  canFreeze: boolean;
  onSnap: (bearing: number) => void;
  onFreeze: () => void;
}) {
  const rotation = anchor === null ? 0 : anchor + round(pivot);
  const pivotAngle = Math.abs(round(pivot));
  const angle = anchor === null ? null : offsetUnknown ? pivotAngle : storedBearing(rotation);
  const freezeLabel = offsetUnknown ? 'Freeze pivot angle' : 'Freeze azimuth';
  const pivotDirection = pivotAngle === 0 ? '' : pivot < 0 ? ' left' : ' right';
  const arc = Math.min(pivotAngle, 360);
  const arcSegments = Math.ceil(arc / 4);
  return <View style={styles.rose}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ rotate: `${-rotation}deg` }] }]}>
      <View style={styles.roseRing} />
      {ticks.map((bearing) => <View key={bearing} style={[styles.tickPoint, rosePosition(bearing, 39),
        { transform: [{ rotate: `${bearing}deg` }] }]}>
        <View style={[styles.tick, bearing % 30 === 0 && styles.majorTick]} />
      </View>)}
    </View>
    {directions.map((direction, index) => offsetUnknown && anchor === null ? <Pressable key={direction} accessibilityRole="button"
      accessibilityLabel={`Guess ${direction}, ${index * 45} degrees`} disabled={!canSnap} onPress={() => onSnap(index * 45)}
      style={[styles.directionButton, rosePosition(index * 45 - rotation, 38), !canSnap && styles.disabled]}>
      <Text style={styles.roseBearing}>{direction}</Text>
    </Pressable> : <View key={direction} pointerEvents="none"
      style={[styles.roseDirection, rosePosition(index * 45 - rotation, 45)]}>
      <Text style={index % 2 === 0 ? styles.cardinal : styles.intercardinal}>{direction}</Text>
    </View>)}
    {snapReference !== null && anchor === null && referenceSideBearings(snapReference, shape).map((bearing) =>
      <Pressable key={bearing} accessibilityRole="button"
        accessibilityLabel={`Snap to ${bearing} degrees`} accessibilityState={{ disabled: !canSnap }}
        disabled={!canSnap} onPress={() => onSnap(bearing)}
        style={[styles.roseButton, rosePosition(bearing - rotation, 30), !canSnap && styles.disabled]}>
        <Text style={styles.snapLabel}>Snap to</Text>
        <Text style={styles.roseBearing}>{bearing}°</Text>
      </Pressable>)}
    {anchor !== null && <>
      <View pointerEvents="none" style={[styles.pivotMark, rosePosition(0, 35)]} />
      {Array.from({ length: arcSegments }, (_, index) => <View key={index} pointerEvents="none"
        style={[styles.pivotArc, rosePosition(-Math.sign(pivot) * arc * (index + 1) / arcSegments, 35)]} />)}
      <View pointerEvents="none" style={[styles.pivotMark, styles.startMark, rosePosition(-pivot, 35)]} />
      <Text style={styles.pivotReading} accessibilityLabel={`${offsetUnknown ? 'Guessed' : 'Snapped'} starting azimuth ${anchor} degrees. Pivot ${pivotAngle} degrees${pivotDirection}.`}>
        {offsetUnknown ? 'Guess' : 'Snap'} {anchor}° · Pivot {pivotAngle}°{pivotDirection}
      </Text>
    </>}
    <Pressable accessibilityRole="button"
      accessibilityLabel={angle === null ? freezeLabel : `${freezeLabel} at ${angle} degrees${offsetUnknown ? pivotDirection : ''}`}
      accessibilityState={{ disabled: !canFreeze }} disabled={!canFreeze} onPress={onFreeze}
      style={[styles.roseCenter, !canFreeze && styles.disabled]}>
      <Text style={styles.roseReading} adjustsFontSizeToFit numberOfLines={1}>{angle === null ? '—' : `${angle}°`}</Text>
      <Text style={styles.snapLabel}>{freezeLabel}</Text>
    </Pressable>
  </View>;
}

export function AwimMeasurements({
  source, setSource, referenceName, setReferenceName, shape, setShape, reference, setReference,
  referencePoints, setReferencePoints, offsetUnknown, setOffsetUnknown, azimuth, setAzimuth, artifae, setArtifae,
  reverseArtifae, artifaeSignDisabled, toggleArtifaeSign,
}: {
  source: AzimuthSource;
  setSource: (value: AzimuthSource) => void;
  referenceName: string;
  setReferenceName: (value: string) => void;
  shape: ReferenceShape;
  setShape: (value: ReferenceShape) => void;
  reference: string;
  setReference: (value: string) => void;
  referencePoints: [string, string];
  setReferencePoints: (value: [string, string]) => void;
  offsetUnknown: boolean;
  setOffsetUnknown: (value: boolean) => void;
  azimuth: AzimuthReading | null;
  setAzimuth: (value: AzimuthReading | null) => void;
  artifae: string;
  setArtifae: (value: string) => void;
  reverseArtifae: boolean;
  artifaeSignDisabled: boolean;
  toggleArtifaeSign: () => void;
}) {
  const [mode, setMode] = useState<'azimuth' | 'artifae' | null>(null);
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState<number | null>(null);
  const [flat, setFlat] = useState(false);
  const [gyroReady, setGyroReady] = useState(false);
  const [anchor, setAnchor] = useState<number | null>(null);
  const anchorRef = useRef<typeof anchor>(null);
  const turn = useRef(0);
  const previous = useRef<{ z: number; time: number } | null>(null);
  const flatRef = useRef(false);
  const [manual, setManual] = useState('');
  const known = offsetUnknown ? null : parseReferenceOffset(reference);
  const resetAnchor = () => {
    anchorRef.current = null;
    turn.current = 0;
    setAnchor(null);
  };
  const changeMode = (next: typeof mode) => {
    resetAnchor();
    previous.current = null;
    flatRef.current = false;
    setFlat(false);
    setGyroReady(false);
    setLive(null);
    setNotice('');
    setMode(next);
  };

  useEffect(() => {
    if (!mode) return;
    let active = true;
    const subscriptions: Array<{ remove: () => void }> = [];
    let tiltSamples: Array<{ angle: number; timestamp: number }> = [];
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
            tiltSamples = tiltSamples.filter((sample) => sample.timestamp >= timestamp - tiltWindowSeconds);
            tiltSamples.push({ angle: degrees(Math.atan2(across, Math.hypot(y, z))), timestamp });
            setLive(tiltSamples.reduce((sum, sample) => sum + sample.angle, 0) / tiltSamples.length);
          } else {
            tiltSamples = [];
            setLive(null);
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
          turn.current -= degrees((last.z + z) * 0.5 * elapsed);
          setLive(turn.current);
        }));
      }
    })().catch((error: Error) => { if (active) setNotice(error.message); });
    return () => { stopTracking(); app.remove(); };
  }, [mode]);

  const changeOffset = () => {
    resetAnchor();
    if (azimuth?.kind === 'reference') setAzimuth(null);
  };
  const snap = (bearing: number) => {
    if (!flatRef.current || !previous.current) return;
    anchorRef.current = bearing;
    turn.current = 0;
    setNotice('');
    setAnchor(bearing);
    setLive(0);
  };
  const freeze = () => {
    const selected = anchorRef.current;
    if (selected === null || !flatRef.current) return;
    setAzimuth({ kind: 'reference', offset: known, bearing: selected, rotation: round(turn.current) });
    changeMode(null);
  };
  const manualAngle = manual.trim() === '' ? NaN : Number(manual);
  const usesReference = source === 'pivot_from_ref_obj';
  const usesCoordinates = source === 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong';
  const snapModeLabel = offsetUnknown ? 'Ref azimuth unknown: defer snap' : 'Ref azimuth known: snap now';
  const capturedAngle = azimuth?.kind === 'reference' ? referenceMeasurements(azimuth).Azimuth : azimuth?.angle;
  const measuredArtifae = live === null ? null : (reverseArtifae ? -live : live);
  return <View style={styles.section}>
    <Text style={styles.label}>Azimuth{capturedAngle == null ? '' : ` · ${capturedAngle.toFixed(1)}°`}</Text>
    <Text style={styles.hint}>Azimuth source</Text>
    <Choice label="Azimuth source" value={source} options={azimuthSources} onChange={(value) => {
      if (value === source) return;
      setSource(value);
      setAzimuth(null);
      setManual('');
      changeMode(null);
    }} />
    {usesReference && <>
      <Text style={styles.subheading}>Step 1 · Reference object details</Text>
      <View style={styles.referenceRow}>
        <TextInput accessibilityLabel="Reference object name" placeholder="Name" placeholderTextColor={colors.dim}
          style={[styles.input, styles.flex]}
          value={referenceName} maxLength={100} autoCorrect={false} autoCapitalize="none" onChangeText={setReferenceName} />
        <Choice compact label="Reference object shape" value={shape} options={shapeLabels}
          onChange={(value) => { if (value !== shape) { setShape(value); changeOffset(); } }} />
        <Text style={[styles.hint, styles.fieldLabel]}>Offset</Text>
        <TextInput accessibilityLabel="Reference offset from north in degrees" placeholder="°" placeholderTextColor={colors.dim}
          style={[styles.input, styles.offsetInput, offsetUnknown && styles.disabled]} keyboardType="decimal-pad"
          value={offsetUnknown ? '' : reference} editable={!offsetUnknown}
          onChangeText={(value) => { setReference(decimalText(value)); changeOffset(); }} />
      </View>
    </>}
    {(usesReference || usesCoordinates) && <View style={styles.referenceRow}>
      <Text style={[styles.hint, styles.fieldLabel]}>Lat, Long</Text>
      <Text style={[styles.hint, styles.fieldLabel]}>1</Text>
      <TextInput accessibilityLabel={usesCoordinates ? 'Camera latitude, longitude' : 'Point 1 latitude, longitude'}
        style={[styles.input, styles.flex]} value={referencePoints[0]} autoCorrect={false}
        keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
        onChangeText={(value) => setReferencePoints([value, referencePoints[1]])} />
      <Text style={[styles.hint, styles.fieldLabel]}>2</Text>
      <TextInput accessibilityLabel={usesCoordinates ? 'Reference point latitude, longitude' : 'Point 2 latitude, longitude'}
        style={[styles.input, styles.flex]} value={referencePoints[1]} autoCorrect={false}
        keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
        onChangeText={(value) => setReferencePoints([referencePoints[0], value])} />
    </View>}
    {usesReference ? <>
      <Text style={styles.subheading}>Steps 2–3 · Snap and Pivot</Text>
      <View style={styles.row}>
        <Pressable accessibilityRole="switch" accessibilityLabel={snapModeLabel} accessibilityState={{ checked: offsetUnknown }}
          onPress={() => { Keyboard.dismiss(); setOffsetUnknown(!offsetUnknown); changeOffset(); }}
          style={[styles.button, offsetUnknown && styles.primary]}>
          <Text style={styles.buttonText}>{snapModeLabel}</Text>
        </Pressable>
        {mode !== 'azimuth' && <Button title="Measure azimuth" disabled={known === null && !offsetUnknown}
          onPress={() => { Keyboard.dismiss(); changeMode('azimuth'); }} />}
      </View>
      {mode !== 'azimuth' && azimuth?.kind === 'reference' && <Text style={styles.hint}>
        {azimuth.offset === null ? `Guess ${azimuth.bearing}° · Snap deferred` : `Snapped to ${azimuth.bearing}°`}
        {` · Pivot ${Math.abs(azimuth.rotation)}°${azimuth.rotation === 0 ? '' : azimuth.rotation < 0 ? ' left' : ' right'}`}
      </Text>}
      {mode === 'azimuth' && <>
        <Text style={styles.hint}>{offsetUnknown ? 'Guess starting azimuth' : 'Snap to starting azimuth'}</Text>
        <CompassRose snapReference={known} shape={shape} offsetUnknown={offsetUnknown}
          anchor={anchor} pivot={live ?? 0}
          canSnap={flat && gyroReady} canFreeze={anchor !== null && flat}
          onSnap={snap} onFreeze={freeze} />
        <View style={styles.row}>
          {anchor !== null && <Button title={offsetUnknown ? 'Guess again' : 'Snap again'} onPress={resetAnchor} />}
          <Button title="Cancel azimuth measurement" onPress={() => changeMode(null)} />
        </View>
      </>}
    </> : <>
      <View style={styles.row}>
        <TextInput accessibilityLabel="Known photo azimuth" placeholder="Known photo azimuth (°)" placeholderTextColor={colors.dim}
          style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={manual} onChangeText={(value) => setManual(decimalText(value))} />
        <Button title="Use angle" disabled={!Number.isFinite(manualAngle) || manualAngle < 0 || manualAngle >= 360}
          onPress={() => { setAzimuth({ kind: 'direct', angle: storedBearing(manualAngle) }); setManual(''); changeMode(null); }} />
      </View>
    </>}
    <Text style={styles.label}>Artifae</Text>
    <View style={styles.row}>
      <TextInput accessibilityLabel="Artifae in degrees" placeholder="Angle above or below level (°)" placeholderTextColor={colors.dim}
        style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={artifae} onChangeText={(value) => setArtifae(decimalText(value))} />
      <Button title="±" accessibilityLabel="Change entered angle sign" onPress={() => setArtifae(flipSign(artifae))} />
    </View>
    {mode !== 'artifae' ? <Button title="Measure artifae" onPress={() => { Keyboard.dismiss(); changeMode('artifae'); }} /> : <>
      <Text style={styles.hint}>Hold the phone sideways against the camera with its right long edge toward the lens. Hold still to freeze.</Text>
      <View style={styles.readingRow}>
        <Text style={styles.heading}>{measuredArtifae === null ? '—' : `${measuredArtifae.toFixed(1)}°`}</Text>
        <Pressable accessibilityRole="switch" accessibilityLabel="Switch Artifae sign"
          accessibilityState={{ checked: reverseArtifae, disabled: artifaeSignDisabled }}
          disabled={artifaeSignDisabled} onPress={toggleArtifaeSign}
          style={[styles.button, reverseArtifae && styles.primary, artifaeSignDisabled && styles.disabled]}>
          <Text style={styles.buttonText}>{reverseArtifae ? 'Switch sign · On' : 'Switch sign · Off'}</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Button title="Freeze artifae" disabled={measuredArtifae === null || artifaeSignDisabled} onPress={() => {
          if (measuredArtifae !== null) {
            setArtifae(String(round(measuredArtifae)));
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
  rose: { width: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  roseRing: { position: 'absolute', top: '11%', left: '11%', right: '11%', bottom: '11%',
    borderRadius: 1000, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  tickPoint: { position: 'absolute', width: 0, height: 0 },
  tick: { position: 'absolute', top: 0, left: -0.5, width: 1, height: 5, backgroundColor: colors.border },
  majorTick: { left: -1, width: 2, height: 10, backgroundColor: colors.muted },
  roseDirection: { position: 'absolute', width: 30, height: 24, marginLeft: -15, marginTop: -12,
    alignItems: 'center', justifyContent: 'center' },
  cardinal: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  intercardinal: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  roseButton: { position: 'absolute', width: 62, height: 44, marginLeft: -31, marginTop: -22, borderRadius: 10,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  directionButton: { position: 'absolute', width: 44, height: 44, marginLeft: -22, marginTop: -22, borderRadius: 10,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  snapLabel: { color: colors.muted, fontSize: 10, lineHeight: 12, textAlign: 'center' },
  pivotArc: { position: 'absolute', width: 4, height: 4, marginLeft: -2, marginTop: -2, borderRadius: 2,
    backgroundColor: colors.gold },
  pivotMark: { position: 'absolute', width: 10, height: 10, marginLeft: -5, marginTop: -5, borderRadius: 5,
    backgroundColor: colors.gold },
  startMark: { backgroundColor: colors.surface, borderColor: colors.gold, borderWidth: 2 },
  pivotReading: { position: 'absolute', bottom: '22%', color: colors.gold, backgroundColor: colors.surface,
    borderRadius: 6, paddingHorizontal: 6, paddingVertical: 3, fontSize: 13, fontWeight: '700' },
  roseBearing: { color: colors.gold, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  roseCenter: { width: 100, minHeight: 58, borderRadius: 10, backgroundColor: colors.elevated,
    justifyContent: 'center', alignItems: 'center' },
  roseReading: { color: colors.ink, fontSize: 27, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heading: { color: colors.ink, fontSize: 25, fontWeight: '700', minWidth: 88, fontVariant: ['tabular-nums'] },
});
