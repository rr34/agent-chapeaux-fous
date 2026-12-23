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

const degrees = (radians: number) => radians * 180 / Math.PI;
const normalize = (angle: number) => ((angle % 360) + 360) % 360;
const round = (number: number) => Math.round(number * 100) / 100;
export function parseReferenceOffset(text: string) {
  const angle = text.trim() ? Number(text) : NaN;
  return Math.abs(angle) < 360 ? round(normalize(round(angle))) : null;
}
const bearings = [0, 90, 180, 270] as const;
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

function CompassRose({ snapReference, offsetUnknown, heading, canSnap, canFreeze, onSnap, onFreeze }: {
  snapReference: number | null;
  offsetUnknown: boolean;
  heading: number | null;
  canSnap: boolean;
  canFreeze: boolean;
  onSnap: (bearing: number) => void;
  onFreeze: () => void;
}) {
  const angle = heading === null ? null : normalize(Math.round(heading * 10) / 10).toFixed(1);
  const rotation = heading ?? 0;
  return <View style={styles.rose}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ rotate: `${-rotation}deg` }] }]}>
      <View style={styles.roseRing} />
      {ticks.map((bearing) => <View key={bearing} style={[styles.tickPoint, rosePosition(bearing, 39),
        { transform: [{ rotate: `${bearing}deg` }] }]}>
        <View style={[styles.tick, bearing % 30 === 0 && styles.majorTick]} />
      </View>)}
    </View>
    {directions.map((direction, index) => offsetUnknown ? <Pressable key={direction} accessibilityRole="button"
      accessibilityLabel={`Snap to ${direction}, ${index * 45} degrees`} disabled={!canSnap} onPress={() => onSnap(index * 45)}
      style={[styles.directionButton, rosePosition(index * 45 - rotation, 38), !canSnap && styles.disabled]}>
      <Text style={styles.roseBearing}>{direction}</Text>
    </Pressable> : <View key={direction} pointerEvents="none"
      style={[styles.roseDirection, rosePosition(index * 45 - rotation, 45)]}>
      <Text style={index % 2 === 0 ? styles.cardinal : styles.intercardinal}>{direction}</Text>
    </View>)}
    {snapReference !== null && bearings.map((cardinalBearing) => {
      const bearing = round(normalize(snapReference + 90 * Math.round((cardinalBearing - snapReference) / 90)));
      return <Pressable key={cardinalBearing} accessibilityRole="button"
        accessibilityLabel={`Snap to ${bearing} degrees`} accessibilityState={{ disabled: !canSnap }}
        disabled={!canSnap} onPress={() => onSnap(bearing)}
        style={[styles.roseButton, rosePosition(bearing - rotation, 30), !canSnap && styles.disabled]}>
        <Text style={styles.snapLabel}>Snap to</Text>
        <Text style={styles.roseBearing}>{bearing}°</Text>
      </Pressable>;
    })}
    <Pressable accessibilityRole="button" accessibilityLabel={angle === null ? 'Freeze azimuth' : `Freeze azimuth at ${angle} degrees`}
      accessibilityState={{ disabled: !canFreeze }} disabled={!canFreeze} onPress={onFreeze}
      style={[styles.roseCenter, !canFreeze && styles.disabled]}>
      <Text style={styles.roseReading} adjustsFontSizeToFit numberOfLines={1}>{angle === null ? '—' : `${angle}°`}</Text>
      <Text style={styles.snapLabel}>Freeze azimuth</Text>
    </Pressable>
  </View>;
}

export function AwimMeasurements({
  referenceName, setReferenceName, reference, setReference, offsetUnknown, setOffsetUnknown, azimuth, setAzimuth, artifae, setArtifae,
  reverseArtifae, artifaeSignDisabled, toggleArtifaeSign,
}: {
  referenceName: string;
  setReferenceName: (value: string) => void;
  reference: string;
  setReference: (value: string) => void;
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
            setNotice('The phone tilted. Lay it flat and snap to an azimuth again.');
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
              setNotice('Motion readings paused. Align and snap to an azimuth again.');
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
  const capturedAngle = azimuth?.kind === 'direct' ? azimuth.angle
    : azimuth ? normalize(round(azimuth.bearing + azimuth.rotation)) : null;
  const measuredArtifae = live === null ? null : (reverseArtifae ? -live : live);
  return <View style={styles.section}>
    <Text style={styles.label}>Azimuth{capturedAngle === null ? '' : azimuth?.kind === 'reference' && azimuth.offset === null
      ? ` · approx. ${capturedAngle.toFixed(1)}°` : ` · ${capturedAngle.toFixed(1)}°`}</Text>
    <View style={styles.referenceRow}>
      <Text style={[styles.hint, styles.referenceLabel]}>Reference object name</Text>
      <TextInput accessibilityLabel="Reference object name" style={[styles.input, styles.flex]}
        value={referenceName} maxLength={100} autoCorrect={false} autoCapitalize="none" onChangeText={setReferenceName} />
      <Text style={styles.hint}>Offset</Text>
      <TextInput accessibilityLabel="Reference offset from north in degrees" placeholder="°" placeholderTextColor={colors.dim}
        style={[styles.input, styles.offsetInput, offsetUnknown && styles.disabled]} keyboardType="decimal-pad"
        value={offsetUnknown ? '' : reference} editable={!offsetUnknown}
        onChangeText={(value) => { setReference(decimalText(value)); changeOffset(); }} />
    </View>
    <View style={styles.row}>
      <Pressable accessibilityRole="switch" accessibilityLabel="Offset unknown" accessibilityState={{ checked: offsetUnknown }}
        onPress={() => { Keyboard.dismiss(); setOffsetUnknown(!offsetUnknown); changeOffset(); }}
        style={[styles.button, offsetUnknown && styles.primary]}>
        <Text style={styles.buttonText}>{`Offset unknown · ${offsetUnknown ? 'On' : 'Off'}`}</Text>
      </Pressable>
      {mode !== 'azimuth' && <Button title="Measure azimuth" disabled={known === null && !offsetUnknown}
        onPress={() => { Keyboard.dismiss(); changeMode('azimuth'); }} />}
    </View>
    {mode === 'azimuth' && <>
      <Text style={styles.hint}>{anchor !== null
        ? 'Keep the phone flat and point its top edge where you want to measure. Tap the center reading to freeze it.'
        : offsetUnknown ? 'Lay the phone flat along the reference. Tap the closest compass direction.'
          : known === null ? 'Enter the reference offset in degrees.'
            : 'Lay the phone flat with its top edge along the reference. Snap to the azimuth you are facing.'}</Text>
      <CompassRose snapReference={known} offsetUnknown={offsetUnknown}
        heading={anchor === null ? null : anchor + (live ?? 0)}
        canSnap={flat && gyroReady} canFreeze={anchor !== null && flat}
        onSnap={snap} onFreeze={freeze} />
      <Button title="Cancel azimuth measurement" onPress={() => changeMode(null)} />
    </>}
    <View style={styles.row}>
      <TextInput accessibilityLabel="Manual azimuth" placeholder="Manual azimuth (°)" placeholderTextColor={colors.dim}
        style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={manual} onChangeText={(value) => setManual(decimalText(value))} />
      <Button title="Use angle" disabled={!Number.isFinite(manualAngle) || manualAngle < 0 || manualAngle >= 360}
        onPress={() => { setAzimuth({ kind: 'direct', angle: manualAngle }); setManual(''); changeMode(null); }} />
    </View>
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
  hint: { color: colors.muted, lineHeight: 20 },
  input: { color: colors.ink, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 44 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  readingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  referenceRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  referenceLabel: { maxWidth: 92 },
  offsetInput: { width: 70 },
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
  roseBearing: { color: colors.gold, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  roseCenter: { width: 100, minHeight: 58, borderRadius: 10, backgroundColor: colors.elevated,
    justifyContent: 'center', alignItems: 'center' },
  roseReading: { color: colors.ink, fontSize: 27, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heading: { color: colors.ink, fontSize: 25, fontWeight: '700', minWidth: 88, fontVariant: ['tabular-nums'] },
});
