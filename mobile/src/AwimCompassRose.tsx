import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type DimensionValue } from 'react-native';
import { colors } from './theme';

const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const ticks = Array.from({ length: 36 }, (_, index) => index * 10);
const radians = (angle: number) => angle * Math.PI / 180;

function position(angle: number, radius: number): { left: DimensionValue; top: DimensionValue } {
  return {
    left: `${50 + radius * Math.sin(radians(angle))}%`,
    top: `${50 - radius * Math.cos(radians(angle))}%`,
  };
}

function PivotSlice({ pivot, size }: { pivot: number; size: number }) {
  const sweep = Math.min(Math.abs(pivot), 360);
  const count = Math.ceil(sweep / 30);
  const step = count ? sweep / count : 0;
  const radius = size * 0.33;
  const halfWidth = Math.sin(radians(step / 2)) * radius;
  const height = Math.cos(radians(step / 2)) * radius;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {size > 0 && Array.from({ length: count }, (_, index) => (
      <View key={index} style={[StyleSheet.absoluteFill,
        { transform: [{ rotate: `${180 - Math.sign(pivot) * (index + 0.5) * step}deg` }] }]}>
        <View style={[styles.slice, {
          left: size / 2 - halfWidth, borderLeftWidth: halfWidth, borderRightWidth: halfWidth, borderBottomWidth: height,
        }]} />
      </View>
    ))}
    {[0, -pivot].map((bearing, index) => <View key={index} style={[StyleSheet.absoluteFill,
      { transform: [{ rotate: `${bearing}deg` }] }]}>
      <View style={[styles.ray, index === 0 && styles.headingRay]} />
      <View style={[styles.mark, index === 1 && styles.startMark]} />
    </View>)}
  </View>;
}

export function AwimCompassRose({
  heading, startingBearing = null, pivot = 0, deferred = false, selection, freeze,
}: {
  heading: number | null;
  startingBearing?: number | null;
  pivot?: number;
  deferred?: boolean;
  selection?: { bearings: number[]; remembered: number | null; enabled: boolean; onSelect: (bearing: number) => void };
  freeze?: { enabled: boolean; onPress: () => void };
}) {
  const [size, setSize] = useState(0);
  const rotation = heading ?? selection?.remembered ?? 0;
  const angle = deferred ? startingBearing === null ? null : Math.abs(pivot) : heading;
  const label = deferred ? 'Pivot angle' : 'Azimuth';
  const action = deferred ? 'Freeze pivot angle' : 'Freeze azimuth';
  const startLabel = startingBearing === null ? ''
    : `. ${deferred ? 'Guessed' : 'Snapped'} starting azimuth ${startingBearing} degrees. Pivot ${Math.abs(pivot)} degrees${pivot === 0 ? '' : pivot < 0 ? ' left' : ' right'}.`;
  const center = <>
    <Text style={styles.reading} adjustsFontSizeToFit numberOfLines={1}>{angle === null ? '—' : `${angle}°`}</Text>
    <Text style={styles.centerLabel}>{freeze ? action : label}</Text>
  </>;
  return <View style={styles.rose} onLayout={({ nativeEvent }) => setSize(nativeEvent.layout.width)}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ rotate: `${-rotation}deg` }] }]}>
      <View style={styles.ring} />
      {ticks.map((bearing) => <View key={bearing} style={[styles.tickPoint, position(bearing, 39),
        { transform: [{ rotate: `${bearing}deg` }] }]}>
        <View style={[styles.tick, bearing % 30 === 0 && styles.majorTick]} />
      </View>)}
    </View>
    {startingBearing !== null && <PivotSlice pivot={pivot} size={size} />}
    {(!selection || !deferred) && directions.map((direction, index) => (
      <View key={direction} pointerEvents="none" style={[styles.direction,
        position(index * 45 - rotation, selection?.bearings.length ? 30 : 44)]}>
        <Text style={index % 2 === 0 ? styles.cardinal : styles.intercardinal}>{direction}</Text>
      </View>
    ))}
    {selection?.bearings.map((bearing) => {
      const direction = deferred ? directions[bearing / 45] : undefined;
      const selected = bearing === (startingBearing ?? selection.remembered);
      return <Pressable key={bearing} accessibilityRole="button"
        accessibilityLabel={deferred ? `Guess ${direction}, ${bearing} degrees` : `Snap to ${bearing} degrees`}
        accessibilityState={{ disabled: !selection.enabled, selected }}
        disabled={!selection.enabled} onPress={() => selection.onSelect(bearing)}
        style={[styles.option, !deferred && styles.snapOption, position(bearing - rotation, 41),
          selected && styles.selected, !selection.enabled && styles.disabled]}>
        <Text style={styles.bearing}>{direction ?? `${bearing}°`}</Text>
      </Pressable>;
    })}
    {freeze ? <Pressable accessibilityRole="button"
      accessibilityLabel={angle === null ? action : `${action} at ${angle} degrees${startLabel}`}
      accessibilityState={{ disabled: !freeze.enabled }} disabled={!freeze.enabled} onPress={freeze.onPress}
      style={styles.center}>
      {center}
    </Pressable> : <View accessible accessibilityLabel={`${label} ${angle} degrees${startLabel}`} style={styles.center}>
      {center}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  rose: { width: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: '11%', left: '11%', right: '11%', bottom: '11%',
    borderRadius: 1000, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  tickPoint: { position: 'absolute', width: 0, height: 0 },
  tick: { position: 'absolute', top: 0, left: -0.5, width: 1, height: 5, backgroundColor: colors.border },
  majorTick: { left: -1, width: 2, height: 10, backgroundColor: colors.muted },
  direction: { position: 'absolute', width: 30, height: 24, marginLeft: -15, marginTop: -12,
    alignItems: 'center', justifyContent: 'center' },
  cardinal: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  intercardinal: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  option: { position: 'absolute', width: 44, height: 44, marginLeft: -22, marginTop: -22, borderRadius: 10,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  snapOption: { width: 56, marginLeft: -28 },
  selected: { borderColor: colors.gold, backgroundColor: colors.accentPressed },
  disabled: { opacity: 0.5 },
  slice: { position: 'absolute', top: '50%', width: 0, height: 0,
    borderBottomColor: `${colors.gold}22`, borderLeftColor: 'transparent', borderRightColor: 'transparent' },
  ray: { position: 'absolute', top: '17%', bottom: '50%', left: '50%', marginLeft: -1, width: 2, backgroundColor: colors.gold },
  headingRay: { backgroundColor: colors.accent },
  mark: { position: 'absolute', top: '17%', left: '50%', width: 10, height: 10,
    marginLeft: -5, marginTop: -5, borderRadius: 5, backgroundColor: colors.accent },
  startMark: { backgroundColor: colors.surface, borderColor: colors.gold, borderWidth: 2 },
  bearing: { color: colors.ink, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  center: { width: 100, minHeight: 58, borderRadius: 10, backgroundColor: colors.elevated,
    justifyContent: 'center', alignItems: 'center' },
  reading: { color: colors.ink, fontSize: 27, fontWeight: '800', fontVariant: ['tabular-nums'] },
  centerLabel: { color: colors.muted, fontSize: 10, lineHeight: 12, textAlign: 'center' },
});
