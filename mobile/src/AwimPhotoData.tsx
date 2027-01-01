import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native';
import { AwimMeasurements, Button, type AwimMeasurementData, type StartingAzimuth } from './AwimMeasurements';
import {
  azimuthChanges, changeAzimuthSource, changedFields, coordinateText, enteredNumber, fieldNumber, fieldText,
  parseCoordinates, readAzimuthDraft, savedCompass, type AwimPhotoFields,
} from '../../shared/awimAzimuth';
import { colors } from './theme';

export type { AwimPhotoFields } from '../../shared/awimAzimuth';
export { coordinateText as referencePointText } from '../../shared/awimAzimuth';

export function savedStartingAzimuth(fields: AwimPhotoFields): StartingAzimuth | null {
  const snapped = fieldNumber(fields.AzRefObj_SnappedAz);
  if (snapped !== null) return { bearing: snapped, deferred: false };
  const guessed = fieldNumber(fields.AzRefObj_GuessAz);
  return guessed === null ? null : { bearing: guessed, deferred: true };
}

export function savedAwimPhotoData(fields: AwimPhotoFields) {
  const draft = readAzimuthDraft(fields);
  const compass = savedCompass(fields);
  const measurements: AwimMeasurementData = {
    source: draft.source || null, shape: draft.shape || null, referenceName: draft.name,
    reference: draft.offset, referencePoints: draft.points, offsetUnknown: draft.deferred,
    artifae: fieldText(fields.Artifae), compass: compass.heading === null ? undefined : compass,
  };
  return {
    site: fieldText(fields.SiteName),
    point: fieldText(fields.PointName),
    coordinates: coordinateText(fields.Latitude, fields.Longitude),
    measurements,
  };
}

export function AwimField({ label, value, onChange, keyboardType = 'default', maxLength }: {
  label: string; value: string; onChange?: (value: string) => void; keyboardType?: KeyboardTypeOptions; maxLength?: number;
}) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} editable={onChange !== undefined} onChangeText={onChange}
      keyboardType={keyboardType} maxLength={maxLength} autoCorrect={false} autoCapitalize="none" style={styles.input} />
  </View>;
}

type PhotoEdits = {
  setSite: (value: string) => void;
  setPoint: (value: string) => void;
  measurementControls: NonNullable<React.ComponentProps<typeof AwimMeasurements>['controls']>;
};

export function AwimPhotoData({ firstFrame, lastFrame, site, point, measurements, coordinates, navigation, capture, edit }: {
  firstFrame: string;
  lastFrame: string;
  site: string;
  point: string;
  measurements: AwimMeasurementData;
  coordinates?: string;
  navigation?: {
    canGoPrevious: boolean; canGoNext: boolean; nextLabel: string; previous: () => void; next: () => void;
  };
  capture?: PhotoEdits & {
    firstPlaceholder: string;
    frameDigits: number;
    setFirst: (value: string) => void;
    setLast: (value: string) => void;
    autoGps: boolean;
    toggleAutoGps: () => void;
    record: () => void;
    recordDisabled: boolean;
  };
  edit?: PhotoEdits & { setCoordinates: (value: string) => void };
}) {
  const edits = capture ?? edit;
  return <View style={styles.form}>
    <Text style={styles.label}>HDR bracket</Text>
    <View style={styles.bracketRow}>
      {navigation && <Button title="Previous" accessibilityLabel="Previous saved photo"
        disabled={!navigation.canGoPrevious} onPress={navigation.previous} />}
      <TextInput accessibilityLabel="First frame" value={firstFrame} editable={capture !== undefined}
        placeholder={capture?.firstPlaceholder || 'First'} placeholderTextColor={capture?.firstPlaceholder ? colors.ink : colors.dim}
        style={styles.frameInput} keyboardType="number-pad" maxLength={capture?.frameDigits} onChangeText={capture?.setFirst} />
      <Text style={styles.label}>–</Text>
      <TextInput accessibilityLabel="Last frame" value={lastFrame} editable={capture !== undefined} placeholder="Last"
        placeholderTextColor={colors.dim} style={styles.frameInput} keyboardType="number-pad"
        maxLength={capture?.frameDigits} onChangeText={capture?.setLast} />
      {navigation && <Button title="Next" accessibilityLabel={navigation.nextLabel}
        disabled={!navigation.canGoNext} onPress={navigation.next} />}
    </View>
    <AwimField label="Site name" value={site} onChange={edits?.setSite} maxLength={100} />
    <AwimField label="Point name" value={point} onChange={edits?.setPoint} maxLength={100} />
    <AwimMeasurements {...measurements} controls={edits?.measurementControls} />
    {capture ? <>
      <Pressable accessibilityRole="checkbox" accessibilityLabel="Save phone GPS with each photo"
        accessibilityState={{ checked: capture.autoGps }} style={styles.checkboxRow} onPress={capture.toggleAutoGps}>
        <View style={[styles.checkbox, capture.autoGps && styles.checkedBox]}>
          {capture.autoGps && <Text style={styles.checkmark}>✓</Text>}
        </View>
        <Text style={styles.label}>Save phone GPS with each photo</Text>
      </Pressable>
      <Button title="Record photo" primary disabled={capture.recordDisabled} onPress={capture.record} />
    </> : <AwimField label="Photo coordinates" value={coordinates ?? ''} onChange={edit?.setCoordinates} />}
  </View>;
}

export function AwimSavedPhotoEditor({ fields, firstFrame, lastFrame, navigation, busy, onSave, onCancel,
  reverseArtifae, toggleArtifaeSign }: {
  fields: AwimPhotoFields;
  firstFrame: string;
  lastFrame: string;
  navigation: React.ComponentProps<typeof AwimPhotoData>['navigation'];
  busy: boolean;
  onSave: (changes: AwimPhotoFields) => void;
  onCancel: () => void;
  reverseArtifae: boolean;
  toggleArtifaeSign: () => void;
}) {
  const initial = savedAwimPhotoData(fields);
  const [site, setSite] = useState(initial.site);
  const [point, setPoint] = useState(initial.point);
  const [coordinates, setCoordinates] = useState(initial.coordinates);
  const [artifae, setArtifae] = useState(initial.measurements.artifae);
  const [draft, setDraft] = useState(() => readAzimuthDraft(fields));
  const [rotationInput, setRotationInput] = useState(() => {
    const before = fieldNumber(fields.RefTripod_BeforePivot);
    const after = fieldNumber(fields.RefTripod_AfterPivot);
    return before === null || after === null ? '' : String(savedCompass(fields).pivot);
  });
  const [lastStartingAzimuth, setLastStartingAzimuth] = useState(() => savedStartingAzimuth(fields));
  const set = <K extends keyof typeof draft,>(key: K, value: (typeof draft)[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  let changes: AwimPhotoFields = {};
  let error = '';
  try {
    const values: AwimPhotoFields = {};
    if (site !== initial.site) values.SiteName = site.trim() || null;
    if (point !== initial.point) values.PointName = point.trim() || null;
    if (coordinates !== initial.coordinates) {
      const { latitude, longitude } = parseCoordinates(coordinates, 'photo coordinates');
      values.Latitude = latitude;
      values.Longitude = longitude;
    }
    if (artifae !== initial.measurements.artifae) {
      const angle = enteredNumber(artifae, 'an artifae', -90, 90);
      if (angle !== fieldNumber(fields.Artifae)) {
        values.Artifae = angle;
        values.ArtSource = angle === null ? null : 'direct from user';
      }
    }
    changes = { ...changedFields(fields, values), ...azimuthChanges(fields, draft) };
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure);
  }
  const compass = savedCompass({ ...fields, ...changes });
  return <View style={styles.form}>
    <AwimPhotoData firstFrame={firstFrame} lastFrame={lastFrame} navigation={navigation}
      site={site} point={point} coordinates={coordinates}
      measurements={{
        source: draft.source || null, shape: draft.shape || null, referenceName: draft.name, reference: draft.offset,
        referencePoints: draft.points, offsetUnknown: draft.deferred, artifae,
        compass: compass.heading === null ? undefined : compass,
      }}
      edit={busy ? undefined : {
        setSite, setPoint, setCoordinates,
        measurementControls: {
          setSource: (source) => {
            setDraft((current) => changeAzimuthSource(current, source));
            setRotationInput('');
          },
          setReferenceName: (value) => set('name', value), setShape: (value) => set('shape', value),
          setReference: (value) => set('offset', value), setReferencePoints: (value) => set('points', value),
          setOffsetUnknown: (value) => set('deferred', value),
          setAzimuth: (reading) => {
            if (reading?.kind === 'direct') {
              setDraft((current) => ({ ...current, source: current.source || 'user_direct_entry', direct: String(reading.angle) }));
            } else if (reading?.kind === 'reference') {
              setDraft((current) => ({ ...current, starting: String(reading.bearing), before: '0',
                after: String(Math.abs(reading.rotation)), direction: reading.rotation < 0 ? 'left' : 'right' }));
              setRotationInput(String(reading.rotation));
            }
          },
          manualAzimuth: { value: draft.direct, set: (value) => set('direct', value) },
          pivotDraft: {
            starting: draft.starting, rotation: rotationInput, setStarting: (value) => set('starting', value),
            setRotation: (value) => {
              const text = value.trim();
              const left = text.startsWith('-');
              setRotationInput(value);
              setDraft((current) => ({ ...current, before: text ? '0' : '',
                after: text === '-' || text === '+' ? text : text.replace(/^[+-]/u, ''),
                direction: text ? left ? 'left' : 'right' : '' }));
            },
          },
          lastStartingAzimuth, setLastStartingAzimuth, setArtifae, reverseArtifae, toggleArtifaeSign,
          artifaeSignDisabled: busy,
        },
      }} />
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    <View style={styles.actions}>
      <Button title="Save changes" primary disabled={busy || !!error || !Object.keys(changes).length} onPress={() => onSave(changes)} />
      <Button title="Cancel" disabled={busy} onPress={onCancel} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  form: { gap: 14 },
  bracketRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  frameInput: { flex: 1, minWidth: 0, color: colors.ink, borderWidth: 1, borderColor: colors.border,
    borderRadius: 7, paddingHorizontal: 4, paddingVertical: 0, minHeight: 40, textAlign: 'center', fontVariant: ['tabular-nums'] },
  field: { gap: 5 },
  checkboxRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkbox: { width: 22, height: 22, borderRadius: 4, borderWidth: 1, borderColor: colors.accent,
    alignItems: 'center', justifyContent: 'center' },
  checkedBox: { backgroundColor: colors.accentPressed },
  checkmark: { color: colors.ink, fontSize: 14, fontWeight: '800' },
  label: { color: colors.ink, fontWeight: '600' },
  error: { color: colors.error },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { color: colors.ink, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: 45 },
});
