export type AwimPhotoFields = Record<string, string | number | null>;

export const azimuthSources = {
  pivot_from_ref_obj: 'Pivot from reference object',
  celestial_body_in_photo: 'Celestial body in photo',
  user_direct_entry: 'Direct entry',
  camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong: 'Camera and reference point coordinates',
  known_azimuth_to_pixel_in_photo: 'Known azimuth to a pixel in the photo',
} as const;
export type AzimuthSource = keyof typeof azimuthSources;
export const shapeLabels = { line: 'Line', triangle: 'Triangle', rectangle: 'Rectangle', pentagon: 'Pentagon' } as const;
const shapeSides = { line: 2, triangle: 3, rectangle: 4, pentagon: 5 } as const;
export type ReferenceShape = keyof typeof shapeSides;
export const compassGuesses = Array.from({ length: 8 }, (_, index) => index * 45);

const legacySources: Partial<Record<string, AzimuthSource>> = {
  'offset from reference object': 'pivot_from_ref_obj',
  'celestial object in photo': 'celestial_body_in_photo',
  'direct from user': 'user_direct_entry',
  'known camera latlong and pixel coords of point-in-photo with latlong': 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong',
  'known azimuth to pixel in photo': 'known_azimuth_to_pixel_in_photo',
};

export const roundAngle = (angle: number) => Math.round(angle * 100) / 100;
export const storeBearing = (angle: number) => roundAngle(((roundAngle(angle) % 360) + 360) % 360);
export const fieldText = (value: string | number | null | undefined) => String(value ?? '');
export const fieldNumber = (value: string | number | null | undefined) =>
  value == null || !String(value).trim() || !Number.isFinite(Number(value)) ? null : Number(value);
export const isReferenceShape = (shape: unknown): shape is ReferenceShape =>
  typeof shape === 'string' && Object.hasOwn(shapeSides, shape);

export function referenceSideBearings(offset: number, shape: ReferenceShape) {
  const sides = shapeSides[shape];
  return Array.from({ length: sides }, (_, index) => storeBearing(offset + index * 360 / sides));
}

export function parseReferenceOffset(text: string) {
  const angle = fieldNumber(text);
  return angle !== null && Math.abs(angle) < 360 ? storeBearing(angle) : null;
}

export function coordinateText(latitude: AwimPhotoFields[string] | undefined, longitude: AwimPhotoFields[string] | undefined) {
  return latitude == null && longitude == null ? '' : `${fieldText(latitude)}, ${fieldText(longitude)}`;
}

export function parseCoordinates(value: string, label: string) {
  if (!value.trim()) return { latitude: null, longitude: null };
  const parts = value.split(',').map((part) => part.trim());
  const [latitude, longitude] = parts.map(Number);
  if (latitude === undefined || longitude === undefined || parts.length !== 2 ||
    parts.some((part) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(part)) ||
    Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw new Error(`Enter ${label} as latitude, longitude within ±90° and ±180°.`);
  }
  return { latitude, longitude };
}

export function enteredNumber(text: string, label: string, min: number, max: number, exclusiveMax = false) {
  if (!text.trim()) return null;
  const value = fieldNumber(text);
  if (value === null || value < min || (exclusiveMax ? value >= max : value > max)) {
    throw new Error(`Enter ${label} from ${min} to ${exclusiveMax ? `less than ${max}` : max}.`);
  }
  return value;
}

export function changedFields(saved: AwimPhotoFields, values: AwimPhotoFields): AwimPhotoFields {
  return Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    typeof value === 'number' ? fieldNumber(saved[key]) !== value : (saved[key] ?? null) !== value));
}

export type AzimuthDraft = {
  source: AzimuthSource | '';
  shape: ReferenceShape | '';
  name: string;
  offset: string;
  deferred: boolean;
  points: [string, string];
  starting: string;
  direction: 'left' | 'right' | '';
  before: string;
  after: string;
  direct: string;
};

export function readAzimuthDraft(fields: AwimPhotoFields): AzimuthDraft {
  const source = fieldText(fields.AzSource);
  return {
    source: Object.hasOwn(azimuthSources, source) ? source as AzimuthSource : legacySources[source] ?? '',
    shape: isReferenceShape(fields.AzRefObj_Shape) ? fields.AzRefObj_Shape : '',
    name: fieldText(fields.AzRefObj_Name),
    offset: fieldText(fields.AzRefObj_OneSideActualAz),
    deferred: fields.AzRefObj_OneSideActualAz == null,
    points: [coordinateText(fields.AzRefObj_Pt1Latitude, fields.AzRefObj_Pt1Longitude),
      coordinateText(fields.AzRefObj_Pt2Latitude, fields.AzRefObj_Pt2Longitude)],
    starting: fieldText(fields.AzRefObj_SnappedAz ?? fields.AzRefObj_GuessAz),
    direction: fields.RefTripodDirectionPivoted === 'left' || fields.RefTripodDirectionPivoted === 'right'
      ? fields.RefTripodDirectionPivoted : '',
    before: fieldText(fields.RefTripod_BeforePivot),
    after: fieldText(fields.RefTripod_AfterPivot),
    direct: fieldText(fields.Azimuth),
  };
}

export function changeAzimuthSource(draft: AzimuthDraft, source: AzimuthDraft['source']): AzimuthDraft {
  if (source === draft.source) return draft;
  return {
    ...draft, source, shape: draft.shape || 'rectangle',
    starting: '', before: '', after: '', direction: '',
    direct: source === 'pivot_from_ref_obj' ? '' : draft.direct,
  };
}

function closestBearing(guess: number, bearings: number[]) {
  const distance = (bearing: number) => Math.abs(((guess - bearing + 540) % 360) - 180);
  return bearings.reduce((best, candidate) => distance(candidate) < distance(best) ? candidate : best, bearings[0] ?? guess);
}

export function azimuthChanges(saved: AwimPhotoFields, draft: AzimuthDraft): AwimPhotoFields {
  const original = readAzimuthDraft(saved);
  const changes: AwimPhotoFields = {};
  const pivoting = draft.source === 'pivot_from_ref_obj';
  const usesPoints = pivoting || draft.source === 'camera_latlong_and_pixel_coords_of_point_in_photo_with_latlong';
  if (draft.source !== original.source) changes.AzSource = draft.source || null;
  if (usesPoints) {
    draft.points.forEach((point, index) => {
      if (point === original.points[index]) return;
      const { latitude, longitude } = parseCoordinates(point, `reference point ${index + 1}`);
      changes[`AzRefObj_Pt${index + 1}Latitude`] = latitude;
      changes[`AzRefObj_Pt${index + 1}Longitude`] = longitude;
    });
  }
  if (pivoting && draft.name !== original.name) changes.AzRefObj_Name = draft.name.trim() || null;
  const geometry = ['source', 'shape', 'offset', 'deferred', 'starting', 'direction', 'before', 'after'] as const;
  if (pivoting && geometry.some((key) => draft[key] !== original[key])) {
    const shape = draft.shape || 'rectangle';
    const offset = draft.deferred ? null : parseReferenceOffset(draft.offset);
    if (!draft.deferred && offset === null) throw new Error('Enter a reference offset between −360° and 360°, or defer the snap.');
    const starting = enteredNumber(draft.starting, 'a starting azimuth', 0, 360, true);
    const before = enteredNumber(draft.before, 'a reading before pivot', -9999999, 9999999);
    const after = enteredNumber(draft.after, 'a reading after pivot', -9999999, 9999999);
    const snapped = starting !== null && offset !== null ? closestBearing(starting, referenceSideBearings(offset, shape)) : null;
    const movement = before !== null && after !== null && draft.direction
      ? roundAngle(Math.abs(after - before)) * (draft.direction === 'left' ? -1 : 1) : null;
    Object.assign(changes, {
      AzRefObj_Shape: shape, AzRefObj_OneSideActualAz: offset,
      AzRefObj_GuessAz: starting !== null && draft.deferred ? closestBearing(starting, compassGuesses) : null,
      AzRefObj_SnappedAz: snapped,
      RefTripodDirectionPivoted: draft.direction || null, RefTripod_BeforePivot: before, RefTripod_AfterPivot: after,
      Azimuth: snapped !== null && movement !== null ? storeBearing(snapped + movement) : null,
    });
  }
  if (!pivoting && (draft.direct !== original.direct || draft.source !== original.source)) {
    const direct = enteredNumber(draft.direct, 'an azimuth', 0, 360, true);
    changes.Azimuth = direct === null ? null : storeBearing(direct);
    if (direct !== null && !draft.source) changes.AzSource = 'user_direct_entry';
    if (original.source === 'pivot_from_ref_obj') {
      Object.assign(changes, {
        AzRefObj_Name: null, AzRefObj_Shape: null, AzRefObj_OneSideActualAz: null,
        AzRefObj_GuessAz: null, AzRefObj_SnappedAz: null,
        RefTripodDirectionPivoted: null, RefTripod_BeforePivot: null, RefTripod_AfterPivot: null,
      });
    }
  }
  return changedFields(saved, changes);
}

export function savedCompass(fields: AwimPhotoFields) {
  const azimuth = fieldNumber(fields.Azimuth);
  const snapped = fieldNumber(fields.AzRefObj_SnappedAz);
  const guessed = fieldNumber(fields.AzRefObj_GuessAz);
  const before = fieldNumber(fields.RefTripod_BeforePivot);
  const after = fieldNumber(fields.RefTripod_AfterPivot);
  const direction = fields.RefTripodDirectionPivoted;
  const pivot = before !== null && after !== null && (direction === 'left' || direction === 'right')
    ? roundAngle(Math.abs(after - before)) * (direction === 'left' ? -1 : 1) : null;
  if (azimuth === null && guessed !== null && pivot !== null && snapped === null) {
    return { heading: storeBearing(guessed + pivot), startingBearing: guessed, pivot, deferred: true };
  }
  return { heading: azimuth, startingBearing: azimuth !== null && pivot !== null ? snapped : null, pivot: pivot ?? 0, deferred: false };
}
