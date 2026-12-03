import { LEVELS, useApp } from "../state";

/** Beginner / Intermediate / Advanced, in the top bar. Changing it never loses work: it only shows or hides features. */
export function LevelSwitch() {
  const { level, setLevel } = useApp();
  return (
    <div className="level-switch" role="radiogroup" aria-label="Skill level">
      {LEVELS.map((l) => (
        <button key={l.k} role="radio" aria-checked={level === l.k} aria-label={l.label} className={level === l.k ? "on" : ""} title={`${l.label}: ${l.blurb}`}
          onClick={() => setLevel(l.k)}
          onKeyDown={(e) => {
            const i = LEVELS.findIndex((x) => x.k === level);
            if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); setLevel(LEVELS[Math.min(LEVELS.length - 1, i + 1)].k); }
            if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); setLevel(LEVELS[Math.max(0, i - 1)].k); }
          }}
          tabIndex={level === l.k ? 0 : -1}>
          <span className="full">{l.label}</span><span className="short" aria-hidden="true">{l.short}</span>
        </button>
      ))}
    </div>
  );
}
