import React, { useEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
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
          // Core Motion and Android's accelerometer report opposite gravity signs.
          tilt.current = stable ? degrees(Math.atan2((Platform.OS === 'ios' ? -1 : 1) * y, Math.hypot(x, z))) : null;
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

  const known = reference.trim() === '' ? NaN : Number(reference);
  const validReference = Number.isFinite(known) && known >= 0 && known < 360;
  const snap = (snapped: number) => {
    if (!validReference || !flatRef.current || !previous.current) return;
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
    <TextInput accessibilityLabel="Reference bearing in degrees" placeholder="Reference bearing (°)" placeholderTextColor={colors.dim}
      style={styles.input} keyboardType="decimal-pad" value={reference} editable={!anchor} onChangeText={setReference} />
    {mode !== 'azimuth' && <Button title="Measure azimuth" onPress={() => changeMode('azimuth')} />}
    {mode === 'azimuth' && <>
      <Text style={styles.hint}>{anchor ? 'Keep the phone flat and point its top edge in the direction to record.' : 'Lay the phone flat with its top edge pointing along the reference. Tap the direction you are facing.'}</Text>
      <View style={styles.row}>{bearings.map((guess, index) => {
        const snapped = normalize(known + 90 * Math.round((guess - known) / 90));
        return <Button key={guess} title={validReference ? `${cardinal[index]} ${round(snapped)}°` : cardinal[index]!}
          disabled={!validReference || !flat} onPress={() => snap(snapped)} />;
      })}</View>
      <View style={styles.rose} accessibilityLabel={live === null ? 'Awaiting reference' : `Heading ${live.toFixed(1)} degrees`}>
        <Text style={styles.roseNorth}>N</Text>
        {live !== null && <Text style={[styles.needle, { transform: [{ rotate: `${live}deg` }] }]}>↑</Text>}
        <Text style={styles.heading}>{live === null ? '—' : `${live.toFixed(1)}°`}</Text>
      </View>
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
    {mode !== 'artifae' ? <Button title="Measure artifae" onPress={() => changeMode('artifae')} /> : <>
      <Text style={styles.hint}>Hold the phone against the camera with its top edge pointing in the direction of the lens. Hold still to freeze.</Text>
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

export function Button({ title, onPress, disabled, primary }: {
  title: string; onPress: () => void; disabled?: boolean; primary?: boolean;
}) {
  return <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled}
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
  rose: { alignSelf: 'center', borderRadius: 60, borderWidth: 1, borderColor: colors.border, width: 120, height: 120, alignItems: 'center', justifyContent: 'center' },
  roseNorth: { position: 'absolute', top: 5, color: colors.muted },
  needle: { color: colors.gold, fontSize: 45, lineHeight: 50 },
  heading: { color: colors.ink, fontSize: 21, fontVariant: ['tabular-nums'] },
});
