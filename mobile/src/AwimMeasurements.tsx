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
const cardinal = ['N', 'E', 'S', 'W'] as const;
const ticks = Array.from({ length: 36 }, (_, index) => index * 10);
const radians = (angle: number) => angle * Math.PI / 180;

function rosePosition(angle: number, radius: number): { left: DimensionValue; top: DimensionValue } {
  return {
    left: `${50 + radius * Math.sin(radians(angle))}%`,
    top: `${50 - radius * Math.cos(radians(angle))}%`,
  };
}

function CompassRose({ reference, heading, canSnap, onSnap }: {
  reference: number; heading: number | null; canSnap: boolean; onSnap: (bearing: number) => void;
}) {
  const hasReference = Number.isFinite(reference);
  return <View style={styles.compass}>
    <Text style={styles.heading} accessibilityLabel={heading === null ? 'Awaiting reference' : `Azimuth ${heading.toFixed(1)} degrees`}>
      {heading === null ? '—' : `${normalize(Math.round(heading * 10) / 10).toFixed(1)}°`}
    </Text>
    <View style={styles.rose}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ rotate: `${-(heading ?? 0)}deg` }] }]}>
        <View style={styles.roseRing} />
        {ticks.map((bearing) => <View key={bearing} style={[styles.tickPoint, rosePosition(bearing, 39),
          { transform: [{ rotate: `${bearing}deg` }] }]}>
          <View style={[styles.tick, bearing % 30 === 0 && styles.majorTick]} />
        </View>)}
      </View>
      {bearings.map((cardinalBearing, index) => {
        const bearing = hasReference ? normalize(reference + 90 * Math.round((cardinalBearing - reference) / 90)) : cardinalBearing;
        const position = heading === null ? cardinalBearing : bearing - heading;
        return <Pressable key={cardinalBearing} accessibilityRole="button"
          accessibilityLabel={`Align ${cardinal[index]} at ${round(bearing)} degrees`}
          disabled={!hasReference || !canSnap} onPress={() => onSnap(bearing)}
          style={[styles.roseButton, rosePosition(position, 39), (!hasReference || !canSnap) && styles.roseButtonDisabled]}>
          <Text style={styles.buttonText}>{cardinal[index]}</Text>
          {hasReference && <Text style={styles.roseBearing}>{round(bearing)}°</Text>}
        </Pressable>;
      })}
    </View>
  </View>;
}

export function AwimMeasurements({ reference, setReference, azimuth, setAzimuth, artifae, setArtifae }: {
  reference: string;
  setReference: (value: string) => void;
  azimuth: AzimuthReading | null;
  setAzimuth: (value: AzimuthReading | null) => void;
  artifae: string;
  setArtifae: (value: string) => void;
}) {
  const [mode, setMode] = useState<'azimuth' | 'artifae' | null>(null);
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState<number | null>(null);
  const [flat, setFlat] = useState(false);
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
            setNotice('The phone tilted. Lay it flat and tap a reference again.');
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
            setNotice('Motion readings paused. Align and tap a reference again.');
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
    if (!Number.isFinite(known) || !flatRef.current || !previous.current) return;
    const value = { actual: known, snapped };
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
  return <View style={styles.section}>
    <Text style={styles.label}>Azimuth{azimuth ? ` · ${azimuth.Azimuth.toFixed(1)}°` : ''}</Text>
    <Text style={styles.hint}>Reference offset from north (°)</Text>
    <TextInput accessibilityLabel="Reference offset from north in degrees" placeholder="0" placeholderTextColor={colors.dim}
      style={styles.input} keyboardType="numbers-and-punctuation" value={reference} editable={!anchor} onChangeText={setReference} />
    {mode !== 'azimuth' && <Button title="Measure azimuth" onPress={() => { Keyboard.dismiss(); changeMode('azimuth'); }} />}
    {mode === 'azimuth' && <>
      <Text style={styles.hint}>{anchor ? 'Keep the phone flat and point its top edge in the direction to record.' : 'Lay the phone flat with its top edge pointing along the reference. Tap the direction you are facing.'}</Text>
      <CompassRose reference={known} heading={live} canSnap={flat} onSnap={snap} />
      <View style={styles.row}><Button title="Freeze azimuth" disabled={!anchor || !flat} onPress={freeze} /><Button title="Cancel" onPress={() => changeMode(null)} /></View>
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
    {mode !== 'artifae' ? <Button title="Measure artifae" onPress={() => { Keyboard.dismiss(); changeMode('artifae'); }} /> : <>
      <Text style={styles.hint}>Hold the phone sideways against the camera with its right long edge toward the lens. Hold still to freeze.</Text>
      <Text style={styles.heading}>{live === null ? '—' : `${live.toFixed(1)}°`}</Text>
      <View style={styles.row}>
        <Button title="Freeze artifae" disabled={live === null} onPress={() => {
          if (tilt.current !== null) { setArtifae(String(round(tilt.current))); changeMode(null); }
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
  compass: { alignItems: 'center', gap: 4 },
  rose: { width: '100%', aspectRatio: 1 },
  roseRing: { position: 'absolute', top: '11%', left: '11%', right: '11%', bottom: '11%',
    borderRadius: 1000, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  tickPoint: { position: 'absolute', width: 0, height: 0 },
  tick: { position: 'absolute', top: 0, left: -0.5, width: 1, height: 5, backgroundColor: colors.border },
  majorTick: { left: -1, width: 2, height: 10, backgroundColor: colors.muted },
  roseButton: { position: 'absolute', width: 56, height: 52, marginLeft: -28, marginTop: -26, borderRadius: 12,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  roseButtonDisabled: { opacity: 0.65 },
  roseBearing: { color: colors.gold, fontSize: 11, fontVariant: ['tabular-nums'] },
  heading: { color: colors.ink, fontSize: 21, fontVariant: ['tabular-nums'] },
});
