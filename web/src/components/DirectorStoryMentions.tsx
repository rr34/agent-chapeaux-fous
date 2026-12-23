import { useEffect, useMemo, useRef, useState } from "react";
import { storyCaptionPresentation } from "../../../video/src/session-remotion/story-emphasis.mjs";
import { mentionCaption, mentionOverlaps, suggestStoryMentions, validateStoryMentions,
  type StoryMention } from "../../../video/src/session-remotion/story-mentions.mjs";
import { formatDirectorTime } from "../director-time";

type Character = { id: string; name: string; aliases: string[]; archived: boolean; system: boolean };
type Scene = { timestamp: number; M: string; mentions?: StoryMention[] };
type Phrase = Pick<StoryMention, "start" | "end" | "text">;

export function DirectorStoryMentions({ id, scenes, characters, disabled, onChange }: {
  id: string; scenes: Scene[]; characters: Character[]; disabled: boolean;
  onChange: (timestamp: number, mentions: StoryMention[]) => void;
}) {
  const [sceneTime, setSceneTime] = useState<number>();
  const scene = scenes.find(({ timestamp }) => timestamp === sceneTime) ?? scenes[0];
  if (!scene) return null;
  return <fieldset id={id} disabled={disabled} className="director-mention-review" tabIndex={-1}>
    <legend>Review character mentions</legend>
    {scenes.length > 1 && <label>Scene
      <select value={scene.timestamp} onChange={(event) => setSceneTime(Number(event.target.value))}>
        {scenes.map(({ timestamp, M }) => <option key={timestamp} value={timestamp}>
          {formatDirectorTime(timestamp)} · {storyCaptionPresentation({ M }, mentionCaption).message.slice(0, 80)}
        </option>)}
      </select>
    </label>}
    <SceneMentions key={scene.timestamp} scene={scene} characters={characters}
      onChange={(mentions) => onChange(scene.timestamp, mentions)} />
  </fieldset>;
}

function SceneMentions({ scene, characters, onChange }: {
  scene: Scene; characters: Character[]; onChange: (mentions: StoryMention[]) => void;
}) {
  const [phrase, setPhrase] = useState<Phrase>();
  const [query, setQuery] = useState("");
  const [characterId, setCharacterId] = useState("");
  const [error, setError] = useState("");
  const captionText = useRef<HTMLTextAreaElement>(null);
  const characterSearch = useRef<HTMLInputElement>(null);
  const message = storyCaptionPresentation(scene, mentionCaption).message;
  const confirmed = useMemo(() => scene.mentions ?? [], [scene.mentions]);
  const active = useMemo(() => characters.filter(({ archived }) => !archived), [characters]);
  const byId = useMemo(() => new Map(characters.map((character) => [character.id, character])), [characters]);
  const suggestions = useMemo(() => suggestStoryMentions(message, active.filter(({ system }) => !system), confirmed), [message, active, confirmed]);
  const filter = query.trim().toLowerCase();
  const matches = phrase ? active.filter(({ id, name, aliases }) =>
    [name, id, ...aliases].some((value) => value.toLowerCase().includes(filter))) : [];

  useEffect(() => {
    if (phrase) characterSearch.current?.focus();
  }, [phrase]);

  function choose(next: Phrase) {
    setPhrase(next);
    setQuery("");
    setCharacterId("");
    setError("");
  }

  function selectPhrase() {
    const start = captionText.current?.selectionStart ?? 0;
    const end = captionText.current?.selectionEnd ?? 0;
    const raw = message.slice(start, end);
    if (!raw.trim()) {
      setError("Select the caption words you want to link.");
      return;
    }
    const first = start + raw.length - raw.trimStart().length;
    choose({ start: first, end: first + raw.trim().length, text: raw.trim() });
  }

  function confirm(next: Phrase, id: string) {
    try {
      const updated = validateStoryMentions(message, [...confirmed.filter((item) =>
        item.start !== next.start || item.end !== next.end), { ...next, characterId: id }]);
      onChange(updated);
      setPhrase(undefined);
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }

  return <>
    <label>Caption text
      <textarea ref={captionText} className="director-story-text" readOnly rows={3} value={message} />
    </label>
    <div className="director-actions">
      <button type="button" className="button button--quiet" onClick={selectPhrase}>Link selected text</button>
    </div>
    {suggestions.length ? <ul className="director-analysis-options director-mention-list" aria-label="Suggested character links">
      {suggestions.map((suggestion) => <li key={suggestion.start + ":" + suggestion.end}>
        <span>{message.slice(Math.max(0, suggestion.start - 28), suggestion.start)}
          <mark>{suggestion.text}</mark>{message.slice(suggestion.end, suggestion.end + 28)}</span>
        <div className="director-actions">
          {suggestion.characterIds.map((id) => <button key={id} type="button" className="button button--quiet"
            onClick={() => confirm(suggestion, id)}>Link to {byId.get(id)?.name ?? id}</button>)}
          <button type="button" className="button button--quiet" onClick={() => choose(suggestion)}>Choose character</button>
        </div>
      </li>)}
    </ul> : <p className="director-status-note">No unlinked character matches in this scene.</p>}
    {confirmed.length > 0 && <ul className="director-analysis-options director-mention-list" aria-label="Confirmed character links">
      {confirmed.map((mention) => <li key={mention.start}>
        <span><mark>{mention.text}</mark> → {byId.get(mention.characterId)?.name ?? mention.characterId}</span>
        <div className="director-actions">
          <button type="button" className="button button--quiet" onClick={() => choose(mention)}>Change character</button>
          <button type="button" className="button button--quiet"
            onClick={() => {
              onChange(confirmed.filter(({ start }) => start !== mention.start));
              if (phrase && mentionOverlaps(mention, phrase)) setPhrase(undefined);
              setError("");
            }}>Remove link</button>
        </div>
      </li>)}
    </ul>}
    <div hidden={!phrase}>
      {phrase && <p>Link “{phrase.text}” to a character</p>}
      <div className="director-actions">
        <label>Search characters <input type="search" ref={characterSearch} value={query} autoComplete="off"
          onChange={(event) => { setQuery(event.target.value); setCharacterId(""); }} /></label>
        <label>Character <select value={characterId} onChange={(event) => setCharacterId(event.target.value)}>
          <option value="">{matches.length ? "Choose a character" : "No matching characters"}</option>
          {matches.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <button type="button" className="button button--quiet" disabled={!characterId}
          onClick={() => { if (phrase) confirm(phrase, characterId); }}>Confirm link</button>
        <button type="button" className="button button--quiet" onClick={() => setPhrase(undefined)}>Cancel</button>
      </div>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}
