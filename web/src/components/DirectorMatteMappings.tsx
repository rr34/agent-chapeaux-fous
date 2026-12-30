import { matteControls, matteMetrics, mattePatterns, matteResponses, maxMatteMappings,
  type MatteControl, type MatteMapping, type MatteMetric, type MattePattern, type MatteResponse } from "../../../src/director-audio-matte.mjs";
export function DirectorMatteMappings({ pattern, mappings, analyzerLabels, onPattern, onMappings }: {
  pattern: MattePattern; mappings: MatteMapping[];
  analyzerLabels: Record<(typeof matteMetrics)[MatteMetric]["tool"], string>;
  onPattern: (pattern: MattePattern) => void; onMappings: (mappings: MatteMapping[]) => void;
}) {
  const controls = mattePatterns[pattern].controls;
  function update(index: number, change: Partial<MatteMapping>) {
    onMappings(mappings.map((mapping, at) => at === index ? { ...mapping, ...change } : mapping));
  }

  return <div className="director-matte-mappings">
    <label>Pattern<select value={pattern} onChange={(event) => onPattern(event.target.value as MattePattern)}>
      {(Object.keys(mattePatterns) as MattePattern[]).map((key) => <option key={key} value={key}>{mattePatterns[key].label}</option>)}
    </select></label>
    {pattern === "flame" && <p className="object-editor-note">Body and Core export together. Core width changes the inner matte.</p>}
    {mappings.map((mapping, index) => <fieldset key={index}>
      <legend>Mapping {index + 1}</legend>
      <div className="director-actions">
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
        <label>Controls<select value={mapping.control} onChange={(event) => update(index, { control: event.target.value as MatteControl })}>
          {controls.map((control) => <option key={control} value={control}>{matteControls[control]}</option>)}
        </select></label>
        <label>Response<select value={mapping.response} onChange={(event) => update(index, { response: event.target.value as MatteResponse })}>
          {Object.entries(matteResponses).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Amount · {mapping.amount}%
          <input type="range" min={1} max={100} value={mapping.amount} aria-label={`Mapping ${index + 1} amount`}
            onChange={(event) => update(index, { amount: Number(event.target.value) })} />
        </label>
        {mappings.length > 1 && <button className="button button--quiet" type="button" aria-label={`Remove mapping ${index + 1}`}
          onClick={() => onMappings(mappings.filter((_, at) => at !== index))}>Remove</button>}
      </div>
    </fieldset>)}
    <div className="director-actions">
      <button className="button button--quiet" type="button" disabled={mappings.length >= maxMatteMappings}
        onClick={() => onMappings([...mappings, { metric: "onset", control: pattern === "flame" ? "core" : controls[1] ?? controls[0], response: "pulse", amount: 70 }])}>
        Add mapping
      </button>
    </div>
  </div>;
}
