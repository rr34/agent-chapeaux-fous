import { matteControls, matteMetrics, mattePatterns, matteResponses, matteStripeLabels, maxMatteMappings, pianoMatteNotes, stripeResponses,
  type MatteControl, type MatteMapping, type MatteMetric, type MattePattern, type MatteResponse, type MatteStripes,
  type MatteStripeResponse } from "../../../src/director-audio-matte.mjs";

export type StripeSettings = Omit<Extract<MatteStripes, { source: "cqt" }>, "source"> & { source: MatteStripes["source"] };
export type MatteMappingDraft = MatteMapping & { pattern: MattePattern; stripes: StripeSettings };
export const defaultMatteMapping: MatteMappingDraft = {
  pattern: "whole", metric: "bass", control: "opacity", response: "smooth", amount: 100,
  stripes: { source: "cqt", lowMidi: 48, highMidi: 59, blackDb: -60, whiteDb: -10, response: "instant" },
};

export function MatteStripeAxis({ stripes }: { stripes: MatteStripes }) {
  const labels = matteStripeLabels(stripes);
  return <div className="director-matte-stripe-axis" aria-label="Stripe order"
    style={{ gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))` }}>
    {labels.map((label, index) => <span key={label} title={label} aria-label={label}>
      {(labels.length <= 16 || index === 0 || label.startsWith("C") && !label.includes("#")) && label}
    </span>)}
  </div>;
}

function StripeControls({ settings, onChange }: { settings: StripeSettings; onChange: (settings: StripeSettings) => void }) {
  const cqt = settings.source === "cqt";
  const options = cqt ? { ...settings, source: "cqt" as const } : { source: "pitch-class" as const, response: settings.response };
  return <>
    <div className="director-actions">
      <label>Stripe source<select value={settings.source} onChange={(event) => onChange({
        ...settings, source: event.currentTarget.value === "cqt" ? "cqt" : "pitch-class",
      })}>
        <option value="cqt">Note-frequency energy (CQT)</option>
        <option value="pitch-class">Pitch-class energy · 12 stripes</option>
      </select></label>
      {cqt && <>
        <label>Lowest note<select value={settings.lowMidi} onChange={(event) => {
          const lowMidi = Number(event.currentTarget.value);
          onChange({ ...settings, lowMidi, highMidi: Math.max(lowMidi, settings.highMidi) });
        }}>
          {pianoMatteNotes.map(({ midi, label }) => <option key={midi} value={midi}>{label}</option>)}
        </select></label>
        <label>Highest note<select value={settings.highMidi} onChange={(event) => {
          const highMidi = Number(event.currentTarget.value);
          onChange({ ...settings, highMidi, lowMidi: Math.min(highMidi, settings.lowMidi) });
        }}>
          {pianoMatteNotes.map(({ midi, label }) => <option key={midi} value={midi}>{label}</option>)}
        </select></label>
      </>}
      <label>Response<select value={settings.response} onChange={(event) =>
        onChange({ ...settings, response: event.currentTarget.value as MatteStripeResponse })}>
        {Object.entries(stripeResponses).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    {cqt ? <div className="director-actions">
      <label>Black at {settings.blackDb} dB<input type="range" value={settings.blackDb} min={-96} max={settings.whiteDb - 1}
        aria-label="Black level" onChange={(event) => onChange({ ...settings, blackDb: Number(event.currentTarget.value) })} /></label>
      <label>White at {settings.whiteDb} dB<input type="range" value={settings.whiteDb} min={settings.blackDb + 1} max={0}
        aria-label="White level" onChange={(event) => onChange({ ...settings, whiteDb: Number(event.currentTarget.value) })} /></label>
    </div> : <p className="object-editor-note">Each stripe shows the relative strength of that note name across octaves in the current frame.</p>}
    <MatteStripeAxis stripes={options} />
  </>;
}

export function DirectorMatteMappings({ mappings, analyzerLabels, onMappings }: {
  mappings: MatteMappingDraft[];
  analyzerLabels: Record<(typeof matteMetrics)[MatteMetric]["tool"], string>;
  onMappings: (mappings: MatteMappingDraft[]) => void;
}) {
  function update(index: number, change: Partial<MatteMappingDraft>) {
    onMappings(mappings.map((mapping, at) => at === index ? { ...mapping, ...change } : mapping));
  }

  return <div className="director-matte-mappings">
    {mappings.length > 1 && <p className="object-editor-note">
      Mappings on the same pattern share a matte. Different patterns and each stripe mapping export as separate files.
    </p>}
    {mappings.map((mapping, index) => <fieldset key={index}>
      <legend>Mapping {index + 1}</legend>
      <div className="director-actions">
        <label>Pattern<select value={mapping.pattern} onChange={(event) => {
          const pattern = event.target.value as MattePattern;
          const next = mattePatterns[pattern].controls;
          const control = next.includes(mapping.control) && mapping.control !== mattePatterns[mapping.pattern].controls[0]
            ? mapping.control : next[0] ?? mapping.control;
          update(index, { pattern, control });
        }}>
          {(Object.keys(mattePatterns) as MattePattern[]).map((key) => <option key={key} value={key}>{mattePatterns[key].label}</option>)}
        </select></label>
        {mapping.pattern !== "stripes" && <>
        <label>Metric<select value={mapping.metric} onChange={(event) => update(index, { metric: event.target.value as MatteMetric })}>
          {(Object.keys(analyzerLabels) as (keyof typeof analyzerLabels)[]).map((tool) => <optgroup key={tool} label={analyzerLabels[tool]}>
            {Object.entries(matteMetrics).filter(([key, metric]) => metric.tool === tool && !key.startsWith("note-"))
              .map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </optgroup>)}
          <optgroup label="Piano bands">
            {Object.entries(matteMetrics).filter(([key]) => key.startsWith("note-"))
              .map(([key, { label }]) => <option key={key} value={key}>{label.replace(" · Piano band", "")}</option>)}
          </optgroup>
        </select></label>
        {mapping.pattern === "whole" ? <span>Controls brightness</span>
          : <label>Controls<select value={mapping.control} onChange={(event) => update(index, { control: event.target.value as MatteControl })}>
          {mattePatterns[mapping.pattern].controls.map((control) => <option key={control} value={control}>
            {matteControls[control]}
          </option>)}
        </select></label>}
        <label>Response<select value={mapping.response} onChange={(event) => update(index, { response: event.target.value as MatteResponse })}>
          {Object.entries(matteResponses).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Amount · {mapping.amount}%
          <input type="range" min={1} max={100} value={mapping.amount} aria-label={`Mapping ${index + 1} amount`}
            onChange={(event) => update(index, { amount: Number(event.target.value) })} />
        </label>
        </>}
        {mappings.length > 1 && <button className="button button--quiet" type="button" aria-label={`Remove mapping ${index + 1}`}
          onClick={() => onMappings(mappings.filter((_, at) => at !== index))}>Remove</button>}
      </div>
      {mapping.pattern === "stripes" && <StripeControls settings={mapping.stripes} onChange={(stripes) => update(index, { stripes })} />}
    </fieldset>)}
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={mappings.length >= maxMatteMappings}
        onClick={() => {
          const { pattern } = mappings[mappings.length - 1];
          const controls = mattePatterns[pattern].controls;
          onMappings([...mappings, { ...defaultMatteMapping, pattern, metric: "onset",
            control: pattern === "flame" ? "core" : controls[1] ?? controls[0] ?? "opacity", response: "pulse", amount: 70 }]);
        }}>
        Add mapping
      </button>
    </div>
  </div>;
}
