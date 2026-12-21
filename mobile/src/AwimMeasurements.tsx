import React, { useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type DimensionValue } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { colors } from './theme';

export type AzimuthReading = {
  AzSource: 'offset from reference object' | 'direct from user';
  Azimuth: number;
  AzRefObj_Shape?: 'rectangle';
  AzRefObj_OneSideActualAz?: number;
  AzRefObj_GuessAz?: number;
  RefTripodDirectionMoved?: 'left' | 'right';
  RefTripod1?: number;
  RefTripod2?: number;
};

const degrees = (radians: number) => radians * 180 / Math.PI;
const normalize = (angle: number) => ((angle % 360) + 360) % 360;
const round = (number: number) => Math.round(number * 100) / 100;
const bearings = [0, 90, 180, 270] as const;
const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const ticks = Array.from({ length: 36 }, (_, index) => index * 10);
const radians = (angle: number) => angle * Math.PI / 180;

function rosePosition(angle: number, radius: number): { left: DimensionValue; top: DimensionValue } {
  return {
    left: `${50 + radius * Math.sin(radians(angle))}%`,
    top: `${50 - radius * Math.cos(radians(angle))}%`,
  };
}

function CompassRose({ snapReference, heading, canSnap, canFreeze, onSnap, onFreeze }: {
  snapReference: number | null;
  heading: number | null;
  canSnap: boolean;
  canFreeze: boolean;
  onSnap: (bearing: number) => void;
  onFreeze: () => void;
}) {
  const angle = heading === null ? null : normalize(Math.round(heading * 10) / 10).toFixed(1);
  return <View style={styles.rose}>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.roseRing} />
      {ticks.map((bearing) => <View key={bearing} style={[styles.tickPoint, rosePosition(bearing, 39),
        { transform: [{ rotate: `${bearing}deg` }] }]}>
        <View style={[styles.tick, bearing % 30 === 0 && styles.majorTick]} />
      </View>)}
      {directions.map((direction, index) => <View key={direction} style={[styles.roseDirection, rosePosition(index * 45, 45)]}>
        <Text style={index % 2 === 0 ? styles.cardinal : styles.intercardinal}>{direction}</Text>
      </View>)}
    </View>
    {snapReference !== null && bearings.map((cardinalBearing) => {
      const bearing = round(normalize(snapReference + 90 * Math.round((cardinalBearing - snapReference) / 90)));
      return <Pressable key={cardinalBearing} accessibilityRole="button"
        accessibilityLabel={`Snap to azimuth ${bearing} degrees`} accessibilityState={{ disabled: !canSnap }}
        disabled={!canSnap} onPress={() => onSnap(bearing)}
        style={[styles.roseButton, rosePosition(bearing, 30), !canSnap && styles.disabled]}>
        <Text style={styles.snapLabel}>Snap to azimuth</Text>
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

export function AwimMeasurements({ reference, setReference, azimuth, setAzimuth, artifae, setArtifae, reverseArtifae, toggleArtifaeSign }: {
  reference: string;
  setReference: (value: string) => void;
  azimuth: AzimuthReading | null;
  setAzimuth: (value: AzimuthReading | null) => void;
  artifae: string;
  setArtifae: (value: string) => void;
  reverseArtifae: boolean;
  toggleArtifaeSign: () => void;
}) {
  const [mode, setMode] = useState<'azimuth' | 'artifae' | null>(null);
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState<number | null>(null);
  const [flat, setFlat] = useState(false);
  const [snapReference, setSnapReference] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<{ actual: number; snapped: number } | null>(null);
  const anchorRef = useRef<typeof anchor>(null);
  const turn = useRef(0);
  const previous = useRef<{ z: number; time: number } | null>(null);
  const flatRef = useRef(false);
  const tilt = useRef<number | null>(null);
  const [manual, setManual] = useState('');
  const changeMode = (next: typeof mode) => {
    anchorRef.current = null;
    previous.current = null;
    turn.current = 0;
    flatRef.current = false;
    tilt.current = null;
    setSnapReference(null);
    setAnchor(null);
    setFlat(false);
    setLive(null);
    setNotice('');
    setMode(next);
  };

  useEffect(() => {
    if (!mode) return;
    let active = true;
    const subscriptions: Array<{ remove: () => void }> = [];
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
      Accelerometer.setUpdateInterval(50);
      subscriptions.push(Accelerometer.addListener(({ x, y, z }) => {
        if (!active) return;
        const magnitude = Math.hypot(x, y, z);
        const stable = magnitude >= 0.85 && magnitude <= 1.15;
        if (mode === 'azimuth') {
          const up = (Platform.OS === 'ios' ? -z : z) / magnitude;
          const level = stable && up > 0.96;
          flatRef.current = level;
          setFlat(level);
          if (stable && up < 0.9 && anchorRef.current) {
            anchorRef.current = null;
            setAnchor(null);
            setLive(null);
            setNotice('The phone tilted. Lay it flat and snap to an azimuth again.');
          }
        } else {
          // Use the axis across the phone, 90° from the top-edge azimuth orientation.
          const across = Platform.OS === 'ios' ? -x : x;
          tilt.current = stable ? degrees(Math.atan2(across, Math.hypot(y, z))) : null;
          setLive(tilt.current);
        }
      }));
      if (mode === 'azimuth') {
        Gyroscope.setUpdateInterval(20);
        subscriptions.push(Gyroscope.addListener(({ z, timestamp }) => {
          if (!active) return;
          const last = previous.current;
          previous.current = { z, time: timestamp };
          const selected = anchorRef.current;
          if (!selected || !last) return;
          const elapsed = timestamp - last.time;
          if (elapsed <= 0) return;
          if (elapsed > 0.3) {
            anchorRef.current = null;
            setAnchor(null);
            setLive(null);
            setNotice('Motion readings paused. Align and snap to an azimuth again.');
            return;
          }
          turn.current -= degrees((last.z + z) * 0.5 * elapsed);
          setLive(normalize(selected.snapped + turn.current));
        }));
      }
    })().catch((error: Error) => { if (active) setNotice(error.message); });
    return () => { stopTracking(); app.remove(); };
  }, [mode]);

  const offset = reference.trim() === '' ? NaN : Number(reference);
  const known = Math.abs(offset) < 360 ? normalize(round(offset)) : NaN;
  const snap = (snapped: number) => {
    if (snapReference === null || !flatRef.current || !previous.current) return;
    const value = { actual: snapReference, snapped };
    anchorRef.current = value;
    turn.current = 0;
    setNotice('');
    setAnchor(value);
    setLive(snapped);
  };
  const freeze = () => {
    if (!anchor || !anchorRef.current || !flatRef.current) return;
    const rotation = round(turn.current);
    setAzimuth({
      AzSource: 'offset from reference object',
      Azimuth: normalize(round(anchor.snapped + rotation)),
      AzRefObj_Shape: 'rectangle',
      AzRefObj_OneSideActualAz: anchor.actual,
      AzRefObj_GuessAz: anchor.snapped,
      RefTripodDirectionMoved: rotation < 0 ? 'left' : 'right',
      RefTripod1: 0,
      RefTripod2: Math.abs(rotation),
    });
    changeMode(null);
  };
  const manualAngle = manual.trim() === '' ? NaN : Number(manual);
  const measuredArtifae = live === null ? null : (reverseArtifae ? -live : live);
  const switchArtifaeSign = () => {
    toggleArtifaeSign();
    if (mode !== 'artifae' && artifae.trim() !== '' && Number.isFinite(Number(artifae))) {
      setArtifae(String(-Number(artifae)));
    }
  };
  return <View style={styles.section}>
    <Text style={styles.label}>Azimuth{azimuth ? ` · ${azimuth.Azimuth.toFixed(1)}°` : ''}</Text>
    <Text style={styles.hint}>Reference offset from north (°)</Text>
    <TextInput accessibilityLabel="Reference offset from north in degrees" placeholder="0" placeholderTextColor={colors.dim}
      style={styles.input} keyboardType="numbers-and-punctuation" value={reference} editable={!anchor}
      onChangeText={(value) => { setReference(value); setSnapReference(null); }} />
    {mode !== 'azimuth' && <Button title="Measure azimuth" onPress={() => { Keyboard.dismiss(); changeMode('azimuth'); }} />}
    {mode === 'azimuth' && <>
      <Button title="Set snap azimuths" disabled={!Number.isFinite(known) || snapReference === known}
        onPress={() => { Keyboard.dismiss(); setSnapReference(known); }} />
      {snapReference !== null && <Text style={styles.hint}>{anchor
        ? 'Keep the phone flat and point its top edge where you want to measure. Tap the center reading to freeze it.'
        : 'Lay the phone flat with its top edge along the reference. Snap to the azimuth you are facing.'}</Text>}
      <CompassRose snapReference={snapReference} heading={live} canSnap={flat} canFreeze={!!anchor && flat}
        onSnap={snap} onFreeze={freeze} />
      <Button title="Cancel azimuth measurement" onPress={() => changeMode(null)} />
    </>}
    <View style={styles.row}>
      <TextInput accessibilityLabel="Manual azimuth" placeholder="Manual azimuth (°)" placeholderTextColor={colors.dim}
        style={[styles.input, styles.flex]} keyboardType="decimal-pad" value={manual} onChangeText={setManual} />
      <Button title="Use angle" disabled={!Number.isFinite(manualAngle) || manualAngle < 0 || manualAngle >= 360}
        onPress={() => { setAzimuth({ AzSource: 'direct from user', Azimuth: manualAngle }); setManual(''); changeMode(null); }} />
    </View>
    <Text style={styles.label}>Artifae</Text>
    <TextInput accessibilityLabel="Artifae in degrees" placeholder="Angle above or below level (°)" placeholderTextColor={colors.dim}
      style={styles.input} keyboardType="numbers-and-punctuation" value={artifae} onChangeText={setArtifae} />
    {mode !== 'artifae' ? <View style={styles.row}>
      <Button title="Measure artifae" onPress={() => { Keyboard.dismiss(); changeMode('artifae'); }} />
      <Button title="Switch sign" accessibilityLabel="Switch artifae sign" onPress={switchArtifaeSign} />
    </View> : <>
      <Text style={styles.hint}>Hold the phone sideways against the camera with its right long edge toward the lens. Hold still to freeze.</Text>
      <Text style={styles.heading}>{measuredArtifae === null ? '—' : `${measuredArtifae.toFixed(1)}°`}</Text>
      <View style={styles.row}>
        <Button title="Switch sign" accessibilityLabel="Switch artifae sign" onPress={switchArtifaeSign} />
        <Button title="Freeze artifae" disabled={measuredArtifae === null} onPress={() => {
          if (tilt.current !== null) { setArtifae(String(round(reverseArtifae ? -tilt.current : tilt.current))); changeMode(null); }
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
  flex: { flexGrow: 1 },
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
  snapLabel: { color: colors.muted, fontSize: 10, lineHeight: 12, textAlign: 'center' },
  roseBearing: { color: colors.gold, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  roseCenter: { width: 100, minHeight: 58, borderRadius: 10, backgroundColor: colors.elevated,
    justifyContent: 'center', alignItems: 'center' },
  roseReading: { color: colors.ink, fontSize: 27, fontWeight: '800', fontVariant: ['tabular-nums'] },
  heading: { color: colors.ink, fontSize: 21, fontVariant: ['tabular-nums'] },
});
